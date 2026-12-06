"""FastAPI routes for ReviewSense."""
import csv
import logging
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Literal
from urllib.parse import quote
from zipfile import ZipFile

import pandas as pd
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from aspects import index_aspects
from analysis_engine import clean_dataset, compute_dashboard_metrics, review_rows
from column_detector import detect_columns
from model_service import sentiment_service

logger = logging.getLogger("ReviewSenseApp")
app = FastAPI(title="ReviewSense", description="Sentiment Analysis for E-commerce Product Reviews")
STATIC_DIR = Path(__file__).parent / "static"
SAMPLE_CSV_PATH = Path(__file__).parent / "data" / "product_reviews_and_sale.csv"
MAX_BYTES = 32 * 1024 * 1024
MAX_ROWS = 100_000
MAX_COLUMNS = 128
MAX_CELLS = 2_000_000
SESSION_TTL = 2 * 60 * 60
ACTIVE = {"queued", "running"}
session_store = {}
session_lock = Lock()
analysis_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="analysis")


class PredictSingleRequest(BaseModel):
    text: str


class AnalyzeRequest(BaseModel):
    upload_id: str
    column_mapping: dict
    paginated: bool = False
    engine: Literal["auto", "fast"] = "auto"


def session_for(session_id):
    # Call under session_lock so eviction and job reservation are atomic.
    expired = [
        key for key, session in session_store.items()
        if key != "sample" and session.get("state") not in ACTIVE
        and monotonic() - session["accessed"] > SESSION_TTL
    ]
    for key in expired:
        del session_store[key]
    session = session_store.get(session_id)
    if session is None:
        raise HTTPException(404, "Dataset session expired. Please upload the file again.")
    session["accessed"] = monotonic()
    return session


def read_dataset(file: UploadFile):
    filename = re.split(r"[/\\]", file.filename or "dataset.csv")[-1]
    suffix = Path(filename).suffix.lower()
    if suffix not in {".csv", ".tsv", ".xlsx"}:
        raise HTTPException(415, "Choose a CSV, TSV, or XLSX file.")
    if file.size is not None and file.size > MAX_BYTES:
        raise HTTPException(413, "The file exceeds the 32 MB upload limit.")
    source = file.file
    if suffix == ".xlsx":
        with ZipFile(source) as workbook:
            if sum(entry.file_size for entry in workbook.infolist()) > 96 * 1024 * 1024:
                raise HTTPException(413, "This workbook expands beyond 96 MB. Export the review sheet as CSV.")
        source.seek(0)
        df = pd.read_excel(source, engine="openpyxl", nrows=MAX_ROWS + 1)
    else:
        sniff = source.read(64 * 1024)
        encoding = "utf-16" if sniff.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
        sep = "\t" if suffix == ".tsv" else ","
        for candidate in (encoding, "cp1252"):
            if suffix == ".csv":
                head = sniff.decode(candidate, errors="replace")
                try:
                    sep = csv.Sniffer().sniff(head, delimiters=",;\t").delimiter
                except csv.Error:
                    try:
                        sep = csv.Sniffer().sniff(head.splitlines()[0], delimiters=",;\t").delimiter
                    except (IndexError, csv.Error):
                        sep = ","
            source.seek(0)
            try:
                df = pd.read_csv(source, sep=sep, encoding=candidate, nrows=MAX_ROWS + 1)
                if not isinstance(df.index, pd.RangeIndex):
                    raise HTTPException(400, "CSV rows contain more fields than the header.")
                break
            except UnicodeDecodeError:
                if candidate == "cp1252":
                    raise
    if df.empty:
        raise HTTPException(400, "The uploaded file has no data rows.")
    if len(df) > MAX_ROWS or len(df.columns) > MAX_COLUMNS or df.size > MAX_CELLS:
        raise HTTPException(413, "Use at most 100,000 rows, 128 columns, and 2 million cells in one upload.")
    df.columns = df.columns.map(str)
    # Keep columns from re-uploads (for example, an analyzed CSV) separate from new predictions.
    reserved = {"_cleaned_text", "_derived_category", "_parsed_date", "_period", "_temp_num", "_normalized_actual",
                "predicted_sentiment", "confidence"}
    taken = set(df.columns)
    renamed = {}
    for column in df.columns.intersection(reserved):
        candidate = f"{column} (source)"
        while candidate in taken:
            candidate += " (source)"
        renamed[column] = candidate
        taken.add(candidate)
    df = df.rename(columns=renamed)
    return filename, df.replace([float("inf"), float("-inf")], float("nan"))


def validated_mapping(df, mapping):
    names = set(df.columns)
    cols = dict(mapping, all_columns=list(df.columns))
    for key in ("text_column", "label_column", "rating_column", "date_column"):
        column = cols.get(key)
        if key != "text_column" and column is None:
            continue
        if not isinstance(column, str) or column not in names:
            raise HTTPException(400, f"Select a valid {key.replace('_', ' ')}.")
    for key in ("categorical_columns", "numeric_columns"):
        columns = cols.get(key) or []
        if not isinstance(columns, list) or any(not isinstance(c, str) or c not in names for c in columns):
            raise HTTPException(400, f"Select valid {key.replace('_', ' ')}.")
        cols[key] = list(dict.fromkeys(columns))
    return cols


def run_analysis(session, cols, engine, update=lambda stage: None):
    update("Cleaning review text")
    df, summary = clean_dataset(session["df_raw"], cols["text_column"])
    if df.empty:
        raise HTTPException(400, "No usable reviews in the selected column. Check the review text mapping.")

    update("Scoring sentiment")
    results, engine_used = sentiment_service.analyze_texts(df["_cleaned_text"].tolist(), engine)
    update("Finding aspect mentions")
    aspect_summary, aspect_index = index_aspects(df[cols["text_column"]])
    update("Preparing charts and review explorer")
    dashboard = compute_dashboard_metrics(df, cols, results, include_rows=False)
    dashboard["aspects"] = aspect_summary
    export = df.drop(columns="_cleaned_text").assign(
        predicted_sentiment=[r["sentiment"] for r in results],
        confidence=[r["confidence"] for r in results],
    )
    cat_cols = cols.get("categorical_columns") or []
    segment_col = cat_cols[0] if cat_cols else None
    segments = sorted(export[segment_col].dropna().astype(str).unique().tolist())[:100] if segment_col else []
    return {
        "dashboard": dashboard, "aspect_index": aspect_index, "df_export": export, "cleaning_summary": summary,
        "mapping": cols, "engine": engine_used, "segment_col": segment_col, "segments": segments,
    }


def explorer_columns(session):
    excluded = {session["mapping"]["text_column"], "review", "id"}
    return [c for c in session["dashboard"]["display_columns"] if c not in excluded][:3]


def result_for(session_id, session, paginated):
    dashboard = dict(session["dashboard"])
    if paginated:
        dashboard["review_display_columns"] = explorer_columns(session)
        dashboard["review_segments"] = session["segments"]
        dashboard["review_segment_column"] = session["segment_col"]
    else:
        dashboard["table_rows"] = review_rows(
            session["df_export"], session["mapping"]["text_column"], dashboard["display_columns"]
        )
    return {
        "session_id": session_id, "filename": session["filename"], "dashboard": dashboard,
        "detected_columns": session["mapping"], "cleaning_summary": session["cleaning_summary"],
        "engine": session["engine"],
    }


@app.get("/")
def get_index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/sample")
def load_sample_dataset(paginated: bool = False):
    with session_lock:
        sample = session_store.get("sample")
    if not sample:
        df = pd.read_csv(SAMPLE_CSV_PATH)
        sample = {"df_raw": df, "filename": SAMPLE_CSV_PATH.name}
        sample.update(run_analysis(sample, detect_columns(df), "auto"))
        with session_lock:
            sample = session_store.setdefault("sample", sample)
    with session_lock:
        snapshot = sample.copy()
    return result_for("sample", snapshot, paginated)


@app.post("/api/upload")
def upload_file(file: UploadFile = File(...)):
    try:
        filename, df = read_dataset(file)
    except HTTPException:
        raise
    except pd.errors.EmptyDataError:
        raise HTTPException(400, "The uploaded file is empty.") from None
    except Exception:
        logger.exception("Dataset parsing failed")
        raise HTTPException(400, "Could not read this dataset. Check the file format and column separators.") from None
    finally:
        file.file.close()

    cols = detect_columns(df)
    upload_id = str(uuid.uuid4())
    with session_lock:
        idle = sorted(
            (s["accessed"], key) for key, s in session_store.items()
            if key != "sample" and s.get("state") not in ACTIVE
        )
        while len(session_store) >= 8 and idle:
            del session_store[idle.pop(0)[1]]
        session_store[upload_id] = {"df_raw": df, "filename": filename, "accessed": monotonic()}

    return {
        "upload_id": upload_id, "filename": filename, "total_rows": len(df),
        "columns": list(df.columns), "detected_columns": cols,
        "preview": df.head(5).astype(object).where(df.head(5).notna(), None).to_dict("records"),
        "missing_values": {c: int(n) for c, n in df.isna().sum().items()},
        "duplicate_rows": int(df.duplicated().sum()),
    }


def reserve_analysis(req, stage):
    with session_lock:
        session = session_for(req.upload_id)
        cols = validated_mapping(session["df_raw"], req.column_mapping)
        if session.get("state") in ACTIVE:
            raise HTTPException(409, "Analysis for this dataset is already running.")
        if sum(s.get("state") in ACTIVE for s in session_store.values()) >= 2:
            raise HTTPException(429, "ReviewSense is busy. Try again after one analysis finishes.")
        session.update(state=stage, stage="Waiting to start")
        return session, cols


def finish_analysis(session, cols, engine):
    def update(stage):
        with session_lock:
            session.update(state="running", stage=stage)

    try:
        result = run_analysis(session, cols, engine, update)
    except Exception as exc:
        if not isinstance(exc, HTTPException):
            logger.exception("Dataset analysis failed")
        detail = exc.detail if isinstance(exc, HTTPException) else "Analysis failed. Check the dataset and try again."
        with session_lock:
            session.update(state="failed", stage=detail, accessed=monotonic())
        raise HTTPException(exc.status_code if isinstance(exc, HTTPException) else 500, detail) from None
    with session_lock:
        session.update(result, state="complete", stage="Analysis complete", accessed=monotonic())
        return session.copy()


@app.post("/api/analyze")
def analyze_dataset(req: AnalyzeRequest):
    session, cols = reserve_analysis(req, "running")
    snapshot = finish_analysis(session, cols, req.engine)
    return result_for(req.upload_id, snapshot, req.paginated)


def run_job(session, cols, engine):
    try:
        finish_analysis(session, cols, engine)
    except HTTPException:
        # The status endpoint exposes the failure recorded by finish_analysis.
        pass


@app.post("/api/analysis-jobs", status_code=202)
def start_analysis_job(req: AnalyzeRequest):
    session, cols = reserve_analysis(req, "queued")
    analysis_worker.submit(run_job, session, cols, req.engine)
    return {"session_id": req.upload_id}


@app.get("/api/analysis-jobs/{session_id}")
def analysis_status(session_id: str):
    with session_lock:
        session = session_for(session_id).copy()
    state = session.get("state")
    response = {"state": state, "stage": session.get("stage")}
    if state == "complete":
        response["result"] = result_for(session_id, session, paginated=True)
    return response


@app.get("/api/aspect-reviews")
def aspect_reviews(session_id: str, aspect: str, sentiment: Literal["positive", "negative", "neutral"],
                   page: int = Query(1, ge=1), page_size: int = Query(5, ge=1, le=50)):
    with session_lock:
        session = session_for(session_id).copy()
    buckets = session.get("aspect_index", {}).get(aspect)
    if buckets is None:
        raise HTTPException(404, "This aspect is unavailable for the selected dataset.")
    spans = buckets[sentiment]
    total = len(spans) // 3
    page = min(page, max(1, (total + page_size - 1) // page_size))
    texts = session["df_export"][session["mapping"]["text_column"]]
    records = []
    for offset in range((page - 1) * page_size * 3, min(len(spans), page * page_size * 3), 3):
        row, start, end = spans[offset:offset + 3]
        records.append({"row": int(texts.index[row]) + 1, "review": str(texts.iloc[row]),
                        "start": start, "end": end})
    return {"total": total, "page": page, "records": records}


@app.get("/api/reviews")
def list_reviews(
    session_id: str, page: int = Query(1, ge=1), page_size: int = Query(10, ge=1, le=100),
    search: str = Query("", max_length=512), sentiment: Literal["", "positive", "neutral", "negative"] = "",
    segment: str = "",
):
    with session_lock:
        session = session_for(session_id).copy()
    if "df_export" not in session:
        raise HTTPException(404, "Analyze this dataset before browsing reviews.")
    df = session["df_export"]
    text_col = session["mapping"]["text_column"]
    if search:
        df = df[df[text_col].astype(str).str.contains(search, regex=False, case=False, na=False)]
    if sentiment:
        df = df[df["predicted_sentiment"].eq(sentiment)]
    if segment and session["segment_col"]:
        df = df[df[session["segment_col"]].astype(str).eq(segment)]
    total = len(df)
    page = min(page, max(1, (total + page_size - 1) // page_size))
    start = (page - 1) * page_size
    columns = explorer_columns(session)
    return {"total": total, "page": page, "rows": review_rows(df.iloc[start:start + page_size], text_col, columns)}


@app.post("/api/predict_single")
def predict_single_review(req: PredictSingleRequest):
    if not req.text.strip():
        raise HTTPException(400, "Review text cannot be empty.")
    return {"text": req.text, **sentiment_service.predict_single(req.text)}


@app.get("/api/export_csv")
def export_analyzed_csv(session_id: str):
    with session_lock:
        session = session_for(session_id).copy()
    df = session.get("df_export")
    if df is None:
        raise HTTPException(404, "Session data not found for export.")

    def chunks():
        for start in range(0, len(df), 1000):
            yield df.iloc[start:start + 1000].to_csv(index=False, header=start == 0).encode("utf-8")

    name = f"{Path(session['filename']).stem}_reviewsense_analyzed.csv"
    return StreamingResponse(
        chunks(), media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
