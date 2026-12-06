# ReviewSense

ReviewSense analyzes customer review datasets and lets you explore sentiment, ratings, trends, and recurring themes.

## Run locally

Install Python and run the following commands from the project directory.

    python -m pip install -r requirements.txt
    python -m uvicorn main:app --host 127.0.0.1 --port 8000

Open http://127.0.0.1:8000/ for the introduction, workflow, and FAQs. Choose **Open dashboard** to use the analytics workspace. For transformer sentiment, install requirements-local.txt instead. Transformers may download the model on first use and can take substantially longer on CPU, especially for many distinct reviews.

## Dataset limits

Upload a CSV, TSV, or XLSX file with up to 32 MB, 100,000 rows, 128 columns, and 2 million cells. XLSX input uses the first sheet. Use the preview to confirm the text, rating, date, and optional segment mappings before starting analysis.

The interface defaults to English keyword matching for uploads of 10,000 rows or more. Use the Transformer option for model-based sentiment when installed. The result shows which engine provided the scores. Keyword matching is English-only and can miss context and nuance.

Upload sessions and jobs live in the server process. Use one server worker for this local workflow. A server restart clears uploaded sessions and their results.
