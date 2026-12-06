/**
 * ReviewSense - Client Application Logic (Upgraded Executive Theme)
 */

let currentSessionId = null;
let datasetBusy = false;
let reviewRequest;
let searchTimer;
let currentDetectedCols = null;
let currentUploadedId = null;
let currentAnalysis = null;
let currentAllColumns = [];

// Chart.js instances registry
let charts = {};

// Table state
let maxPage = 1;
let currentPage = 1;
const rowsPerPage = 10;

// Setup Chart.js Global Dark Theme Defaults
function configureChartDefaults() {
  if (typeof Chart === "undefined") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) Chart.defaults.animation = false;
  Chart.defaults.color = "#94a3b8";
  Chart.defaults.font.family = "'Plus Jakarta Sans', -apple-system, sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.plugins.tooltip.backgroundColor = "rgba(13, 17, 39, 0.95)";
  Chart.defaults.plugins.tooltip.titleColor = "#ffffff";
  Chart.defaults.plugins.tooltip.bodyColor = "#cbd5e1";
  Chart.defaults.plugins.tooltip.borderColor = "rgba(168, 85, 247, 0.4)";
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 12;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
  Chart.defaults.plugins.tooltip.boxPadding = 6;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.color = "#cbd5e1";
}

document.addEventListener("DOMContentLoaded", () => {
  configureChartDefaults();
  initEventListeners();
  initWorkspace();
  setDatasetBusy(false);
  loadSampleDataset();
});

// --------------------------------------------------------------------------
// Scroll & Fluid Flow Animations
// --------------------------------------------------------------------------

// Event Listeners
// --------------------------------------------------------------------------

function initEventListeners() {
  // Use Sample Dataset Button
  const btnSample = document.getElementById("btn-sample-data");
  if (btnSample) {
    btnSample.addEventListener("click", () => {
      loadSampleDataset(true);
    });
  }

  document.getElementById("retry-sample").addEventListener("click", () => loadSampleDataset(true));

  // Export CSV Button
  const btnExportCsv = document.getElementById("btn-export-csv");
  if (btnExportCsv) {
    btnExportCsv.addEventListener("click", () => {
      if (!currentSessionId) {
        alert("Please analyze a dataset first.");
        return;
      }
      window.location.href = `/api/export_csv?session_id=${encodeURIComponent(currentSessionId)}`;
    });
  }

  // Export Dashboard Snapshot Button
  const btnExportDash = document.getElementById("btn-export-dashboard");
  if (btnExportDash) {
    btnExportDash.addEventListener("click", exportDashboardSnapshot);
  }

  // Toggle Detected Columns Box
  const btnToggleCols = document.getElementById("btn-toggle-columns");
  const colsBox = document.getElementById("columns-config-box");
  if (btnToggleCols && colsBox) {
    btnToggleCols.addEventListener("click", () => {
      colsBox.classList.toggle("open");
    });
  }

  // Re-run Analysis Button
  const btnRerun = document.getElementById("btn-rerun-analysis");
  if (btnRerun) {
    btnRerun.addEventListener("click", runCustomAnalysis);
  }
  document.getElementById("btn-remove-file").addEventListener("click", clearFileSelection);

  // Try a Review Box
  const btnPredictSingle = document.getElementById("btn-predict-single");
  const inputSingle = document.getElementById("single-review-text");
  if (btnPredictSingle && inputSingle) {
    btnPredictSingle.addEventListener("click", predictSingleReview);
    inputSingle.addEventListener("keypress", (e) => {
      if (e.key === "Enter") predictSingleReview();
    });
  }

  // File Upload & Drag-and-Drop
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("file-input");

  if (dropzone && fileInput) {
    document.getElementById("btn-browse").addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("dragover");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleFileUpload(e.dataTransfer.files[0]);
      }
    });
    fileInput.addEventListener("change", (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleFileUpload(e.target.files[0]);
        fileInput.value = "";
      }
    });
  }

  // Table Search and Filters
  const searchInput = document.getElementById("table-search");
  const filterSent = document.getElementById("filter-sentiment");
  const filterCat = document.getElementById("filter-category");

  if (searchInput) searchInput.addEventListener("input", () => {
    reviewRequest?.abort();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyTableFilters, 180);
  });
  if (filterSent) filterSent.addEventListener("change", applyTableFilters);
  if (filterCat) filterCat.addEventListener("change", applyTableFilters);

  // Pagination Controls
  const btnPrev = document.getElementById("btn-page-prev");
  const btnNext = document.getElementById("btn-page-next");
  if (btnPrev) {
    btnPrev.addEventListener("click", () => {
      if (currentPage > 1) {
        currentPage--;
        fetchReviewPage();
      }
    });
  }
  if (btnNext) {
    btnNext.addEventListener("click", () => {
      if (currentPage < maxPage) {
        currentPage++;
        fetchReviewPage();
      }
    });
  }
}

// --------------------------------------------------------------------------
// API Calls & Data Loading
// --------------------------------------------------------------------------

async function apiJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const detail = typeof data?.detail === "string" ? data.detail : `Request failed (${response.status}).`;
    throw Object.assign(new Error(detail), { status: response.status });
  }
  return data;
}

function setDatasetBusy(busy) {
  datasetBusy = busy;
  for (const id of ["btn-export-dashboard", "print-report"]) document.getElementById(id).disabled = !currentSessionId;
  document.getElementById("btn-sample-data").disabled = busy;
  document.getElementById("btn-browse").disabled = busy;
  document.getElementById("btn-rerun-analysis").disabled = busy || !currentDetectedCols || (!currentUploadedId && currentSessionId !== "sample");
  document.getElementById("columns-mapping-fields").inert = busy;
  document.getElementById("analysis-engine").disabled = busy;
  document.getElementById("btn-remove-file").disabled = busy;
  document.getElementById("btn-export-csv").disabled = !currentSessionId;
}

function showAnalysis(data) {
  document.getElementById("retry-sample").hidden = true;
  currentSessionId = data.session_id;
  currentAnalysis = data;
  currentDetectedCols = data.detected_columns;
  if (!currentUploadedId) currentAllColumns = data.detected_columns.all_columns || currentAllColumns;
  const engineNames = {
    fast: "English keyword matching",
    transformer: "Transformer",
    cached: "Precomputed sentiment",
    mixed: "Precomputed or transformer results with keyword fallback"
  };
  updateFileStatus(data.filename, data.cleaning_summary, engineNames[data.engine]);
  updateWorkspace(data);
  renderDashboard(data.dashboard);
}

async function loadSampleDataset(openOverview = false) {
  if (datasetBusy) return;
  setDatasetBusy(true);
  const status = document.getElementById("workspace-status");
  const retry = document.getElementById("retry-sample");
  retry.hidden = true;
  status.textContent = "Loading sample reviews…";
  const slowLoad = setTimeout(() => {
    status.textContent = "Still loading sample reviews. The server may be starting up.";
  }, 5000);
  try {
    updateCleaningStatus("Loading the sample dataset…");
    const data = await apiJson("/api/sample?paginated=true", {cache: "no-store"});
    currentUploadedId = null;
    currentDetectedCols = data.detected_columns;
    document.getElementById("upload-preview").hidden = true;
    showAnalysis(data);
    populateDetectedColumnsUI(currentDetectedCols, currentAllColumns);
    if (openOverview) location.hash = "overview";
  } catch (error) {
    status.textContent = "Could not load the sample reviews. " + error.message;
    updateCleaningStatus(status.textContent);
    retry.hidden = false;
  } finally {
    clearTimeout(slowLoad);
    setDatasetBusy(false);
  }
}

async function handleFileUpload(file) {
  if (datasetBusy) return;
  setDatasetBusy(true);
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error("The file exceeds the 32 MB upload limit.");
    updateCleaningStatus(`Uploading and validating ${file.name}…`);
    const formData = new FormData();
    formData.append("file", file);
    const data = await uploadDataset(formData);
    currentUploadedId = data.upload_id;
    currentAllColumns = data.columns;
    currentDetectedCols = data.detected_columns;
    document.getElementById("columns-config-box").classList.add("open");
    populateDetectedColumnsUI(currentDetectedCols, currentAllColumns);
    renderUploadPreview(file, data);
    updateCleaningStatus("Dataset ready. Confirm the column mapping and select Analyze reviews.");
  } catch (error) {
    updateCleaningStatus(error.message);
  } finally {
    document.getElementById("upload-progress").hidden = true;
    setDatasetBusy(false);
  }
}

function uploadDataset(formData) {
  const progress = document.getElementById("upload-progress");
  progress.hidden = false;
  progress.removeAttribute("value");

  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/upload");
    request.responseType = "json";
    request.upload.addEventListener("progress", event => {
      if (!event.lengthComputable) return;
      progress.max = event.total;
      progress.value = event.loaded;
    });
    request.upload.addEventListener("load", () => {
      progress.removeAttribute("value");
      updateCleaningStatus("Validating the dataset…");
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300 && request.response) resolve(request.response);
      else reject(new Error(request.response?.detail || "Upload failed. Try the file again."));
    });
    request.addEventListener("error", () => reject(new Error("The upload connection failed. Try again.")));
    request.send(formData);
  });
}

function clearFileSelection() {
  currentUploadedId = null;
  document.getElementById("upload-preview").hidden = true;
  document.getElementById("columns-config-box").classList.remove("open");
  currentDetectedCols = currentAnalysis?.detected_columns || null;
  currentAllColumns = currentDetectedCols?.all_columns || [];
  if (currentDetectedCols) populateDetectedColumnsUI(currentDetectedCols, currentAllColumns);
  updateCleaningStatus("Selected file removed.");
  setDatasetBusy(false);
  document.getElementById("btn-browse").focus();
}

function renderUploadPreview(file, data) {
  const addCells = (row, values, tag) => {
    values.forEach(value => {
      const cell = document.createElement(tag);
      cell.textContent = value ?? "—";
      row.appendChild(cell);
    });
  };
  const head = document.getElementById("upload-preview-head");
  head.replaceChildren();
  addCells(head, data.columns, "th");
  const rows = document.getElementById("upload-preview-rows");
  rows.replaceChildren();
  data.preview.forEach(values => {
    const row = rows.insertRow();
    addCells(row, data.columns.map(column => values[column]), "td");
  });
  const missing = Object.values(data.missing_values).reduce((sum, count) => sum + count, 0);
  const size = file.size >= 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${(file.size / 1024).toFixed(1)} KB`;
  document.getElementById("upload-preview-summary").textContent =
    `${file.name} · ${size} · ${data.total_rows.toLocaleString()} rows · ${data.columns.length} columns · ${missing.toLocaleString()} missing values · ${data.duplicate_rows.toLocaleString()} duplicate rows`;
  document.getElementById("analysis-engine").value = data.total_rows >= 10000 ? "fast" : "auto";
  document.getElementById("upload-preview").hidden = false;
}

async function runCustomAnalysis() {
  if (datasetBusy || (!currentUploadedId && currentSessionId !== "sample")) return;
  const getColumn = id => document.getElementById(id).value || null;
  const textColumn = getColumn("select-col-text");
  if (!textColumn) {
    updateCleaningStatus("Select the column containing your review text.");
    document.getElementById("select-col-text").focus();
    return;
  }
  const mapping = {
    text_column: textColumn,
    label_column: getColumn("select-col-label"),
    rating_column: getColumn("select-col-rating"),
    date_column: getColumn("select-col-date"),
    categorical_columns: Array.from(document.querySelectorAll(".select-cat-col"), select => select.value).filter(Boolean),
    numeric_columns: currentDetectedCols.numeric_columns || []
  };
  const uploadId = currentUploadedId || "sample";
  setDatasetBusy(true);
  try {
    updateCleaningStatus("Starting analysis…");
    try {
      await apiJson("/api/analysis-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upload_id: uploadId,
          column_mapping: mapping,
          engine: currentUploadedId ? document.getElementById("analysis-engine").value : "auto"
        })
      });
    } catch (error) {
      if (error.status !== 409) throw error;
    }

    for (;;) {
      const job = await apiJson(`/api/analysis-jobs/${encodeURIComponent(uploadId)}`);
      if (job.state === "complete") {
        showAnalysis(job.result);
        location.hash = "overview";
        break;
      }
      if (job.state === "failed") throw new Error(job.stage);
      updateCleaningStatus(`${job.stage}…`);
      await new Promise(resolve => setTimeout(resolve, 850));
    }
  } catch (error) {
    updateCleaningStatus(error.message);
  } finally {
    setDatasetBusy(false);
  }
}

async function predictSingleReview() {
  const input = document.getElementById("single-review-text");
  const text = input ? input.value.trim() : "";
  if (!text) return;

  const btn = document.getElementById("btn-predict-single");
  const origHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.innerHTML = `<span style="display:inline-block; animation:spin 1s linear infinite;">⏳</span> Predicting...`;
    btn.disabled = true;
  }

  try {
    const res = await fetch("/api/predict_single", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    });
    if (!res.ok) throw new Error("Inference error");
    const data = await res.json();

    const badge = document.getElementById("single-sentiment-badge");
    const confText = document.getElementById("single-confidence-text");
    const meterPos = document.getElementById("meter-pos");
    const meterNeu = document.getElementById("meter-neu");
    const meterNeg = document.getElementById("meter-neg");

    const scorePos = document.getElementById("score-pos");
    const scoreNeu = document.getElementById("score-neu");
    const scoreNeg = document.getElementById("score-neg");

    document.getElementById("single-result-box").hidden = false;
    const sent = data.sentiment.toLowerCase();
    const confPct = Math.round(data.confidence * 1000) / 10;
    const posPct = Math.round((data.scores.positive || 0) * 1000) / 10;
    const neuPct = Math.round((data.scores.neutral || 0) * 1000) / 10;
    const negPct = Math.round((data.scores.negative || 0) * 1000) / 10;

    badge.className = `sentiment-badge badge-${sent}`;
    badge.textContent = sent.toUpperCase();
    confText.textContent = `Confidence: ${confPct}%`;

    meterPos.style.width = `${posPct}%`;
    meterNeu.style.width = `${neuPct}%`;
    meterNeg.style.width = `${negPct}%`;

    scorePos.textContent = `${posPct}%`;
    scoreNeu.textContent = `${neuPct}%`;
    scoreNeg.textContent = `${negPct}%`;

    // Rotate Dial Gauge Needle (Matching Logo aesthetic)
    const needle = document.getElementById("gauge-needle-group");
    needle.removeAttribute("visibility");
    if (needle) {
      if (sent === "positive") {
        needle.style.transform = "rotate(52deg)";
      } else if (sent === "negative") {
        needle.style.transform = "rotate(-52deg)";
      } else {
        needle.style.transform = "rotate(0deg)";
      }
    }
  } catch (err) {
    console.error("Single prediction error:", err);
  } finally {
    if (btn) {
      btn.innerHTML = origHtml;
      btn.disabled = false;
    }
  }
}

// --------------------------------------------------------------------------
// UI Rendering & Updates
// --------------------------------------------------------------------------

function updateFileStatus(filename, cleaningSummary, engine) {
  const badge = document.getElementById("active-file-badge");
  const text = document.getElementById("cleaning-summary-text");
  if (badge) badge.textContent = `Loaded: ${filename}`;
  
  if (text && cleaningSummary) {
    const total = cleaningSummary.total_rows || 0;
    const removed = cleaningSummary.rows_removed || 0;
    const missing = Object.values(cleaningSummary.missing_values_per_col || {}).reduce((a, b) => a + b, 0);
    text.textContent = `${total.toLocaleString()} rows · ${removed.toLocaleString()} empty reviews removed · ${missing.toLocaleString()} missing values${engine ? ` · ${engine}` : ""}`;
  }
}

function updateCleaningStatus(msg) {
  const text = document.getElementById("cleaning-summary-text");
  if (text) text.textContent = msg;
}

function populateDetectedColumnsUI(detected, allCols) {
  const container = document.getElementById("columns-mapping-fields");
  if (!container) return;
  container.innerHTML = "";

  const createSelectGroup = (id, labelText, selectedValue, allowNone = false) => {
    const wrap = document.createElement("div");
    wrap.className = "col-field-group";

    const label = document.createElement("label");
    label.textContent = labelText;
    label.htmlFor = id;
    wrap.appendChild(label);

    const select = document.createElement("select");
    select.id = id;

    if (allowNone || !selectedValue) {
      const optNone = document.createElement("option");
      optNone.value = "";
      optNone.textContent = allowNone ? "None" : "Select a column";
      select.appendChild(optNone);
    }

    allCols.forEach(col => {
      const opt = document.createElement("option");
      opt.value = col;
      opt.textContent = col;
      if (col === selectedValue) opt.selected = true;
      select.appendChild(opt);
    });

    if (allowNone && !selectedValue) {
      select.value = "";
    }

    wrap.appendChild(select);
    return wrap;
  };

  container.appendChild(createSelectGroup("select-col-text", "Review Text Column", detected.text_column, false));
  container.appendChild(createSelectGroup("select-col-label", "Actual Sentiment Label", detected.label_column, true));
  container.appendChild(createSelectGroup("select-col-rating", "Star Rating Column", detected.rating_column, true));
  container.appendChild(createSelectGroup("select-col-date", "Date / Timestamp Column", detected.date_column, true));

  const catCols = detected.categorical_columns || [];
  [catCols[0], catCols[1], catCols[2]].forEach((c, idx) => {
    const group = createSelectGroup(`select-cat-${idx}`, `Categorical Column #${idx+1}`, c, true);
    group.querySelector("select").classList.add("select-cat-col");
    container.appendChild(group);
  });
}

// --------------------------------------------------------------------------
// Dashboard Rendering
// --------------------------------------------------------------------------

function renderDashboard(data) {
  if (!data) return;

  // 1. Top Summary Cards
  const cards = data.summary_cards;
  if (cards) {
    document.getElementById("card-total-reviews").textContent = (cards.total_reviews || 0).toLocaleString();
    document.getElementById("card-pct-positive").textContent = `${cards.pct_positive}%`;
    document.getElementById("card-count-positive").textContent = `${(cards.positive_count || 0).toLocaleString()} reviews`;

    document.getElementById("card-pct-neutral").textContent = `${cards.pct_neutral}%`;
    document.getElementById("card-count-neutral").textContent = `${(cards.neutral_count || 0).toLocaleString()} reviews`;

    document.getElementById("card-pct-negative").textContent = `${cards.pct_negative}%`;
    document.getElementById("card-count-negative").textContent = `${(cards.negative_count || 0).toLocaleString()} reviews`;

    const ratingCard = document.getElementById("card-rating-wrapper");
    if (cards.avg_rating !== null && cards.avg_rating !== undefined) {
      ratingCard.style.display = "flex";
      document.getElementById("card-avg-rating").textContent = `${cards.avg_rating} / 5`;
    } else {
      ratingCard.style.display = "none";
    }
  }

  // 2. Charts
  renderSentimentDistChart(data.sentiment_distribution);
  renderCategoricalCharts(data.categorical_charts);
  renderRatingChart(data.rating_chart);
  renderTrendChart(data.trend_chart);
  renderTopCategoriesChart(data.top_categories_chart);
  renderHeatmap(data.heatmap_chart);
  renderConfusionMatrix(data.confusion_chart);
  renderKeywords(data.keywords_chart);
  renderNumericCharts(data.numeric_charts);

  // 3. AI Insights
  renderAiInsights(data.ai_insights);

  // 4. Review Explorer Table
  populateReviewTable(data);
}

// --------------------------------------------------------------------------
// Individual Chart Renderers with Glowing Dark Theme Palettes
// --------------------------------------------------------------------------

function destroyChart(key) {
  if (charts[key]) {
    charts[key].destroy();
    delete charts[key];
  }
}

function renderSentimentDistChart(data) {
  const box = document.getElementById("chart-box-sentiment");
  if (!data) { box.style.display = "none"; return; }
  box.style.display = "flex";

  destroyChart("sentiment-dist");
  const ctx = document.getElementById("chart-sentiment-dist").getContext("2d");
  charts["sentiment-dist"] = new Chart(ctx, {
    type: "doughnut",
    data: {
      labels: data.labels,
      datasets: [{
        data: data.counts,
        backgroundColor: ["#10b981", "#dbb36e", "#f43f5e"],
        borderWidth: 2,
        borderColor: "rgba(13, 17, 39, 0.9)",
        hoverOffset: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: "bottom" },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${ctx.label}: ${ctx.raw.toLocaleString()} (${data.percentages[ctx.dataIndex]}%)`
          }
        }
      },
      onClick: (_event, items) => {
        if (items.length) exploreSentiment(data.labels[items[0].index].toLowerCase());
      },
      cutout: "64%"
    }
  });

  document.getElementById("takeaway-sentiment-dist").textContent = data.takeaway || "";
}

function renderCategoricalCharts(catCharts) {
  const box0 = document.getElementById("chart-box-categorical-0");
  const box1 = document.getElementById("chart-box-categorical-1");

  if (!catCharts || catCharts.length === 0) {
    box0.style.display = "none";
    box1.style.display = "none";
    return;
  }

  // 1st Categorical Chart
  if (catCharts[0]) {
    box0.style.display = "flex";
    document.getElementById("title-cat-0").textContent = `Sentiment by ${catCharts[0].column}`;
    destroyChart("cat-0");
    const ctx0 = document.getElementById("chart-cat-0").getContext("2d");
    charts["cat-0"] = new Chart(ctx0, {
      type: "bar",
      data: {
        labels: catCharts[0].categories,
        datasets: [
          { label: "Positive %", data: catCharts[0].series.positive, backgroundColor: "#10b981", borderRadius: 4 },
          { label: "Neutral %", data: catCharts[0].series.neutral, backgroundColor: "#dbb36e", borderRadius: 4 },
          { label: "Negative %", data: catCharts[0].series.negative, backgroundColor: "#f43f5e", borderRadius: 4 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { stacked: true, grid: { color: "rgba(255, 255, 255, 0.05)" } },
          y: { stacked: true, max: 100, ticks: { callback: v => v + "%" }, grid: { color: "rgba(255, 255, 255, 0.05)" } }
        },
        plugins: { legend: { position: "top" } }
      }
    });
    document.getElementById("takeaway-cat-0").textContent = catCharts[0].takeaway || "";
  } else {
    box0.style.display = "none";
  }

  // 2nd Categorical Chart
  if (catCharts[1]) {
    box1.style.display = "flex";
    document.getElementById("title-cat-1").textContent = `Sentiment by ${catCharts[1].column}`;
    destroyChart("cat-1");
    const ctx1 = document.getElementById("chart-cat-1").getContext("2d");
    charts["cat-1"] = new Chart(ctx1, {
      type: "bar",
      data: {
        labels: catCharts[1].categories,
        datasets: [
          { label: "Positive %", data: catCharts[1].series.positive, backgroundColor: "#10b981", borderRadius: 4 },
          { label: "Neutral %", data: catCharts[1].series.neutral, backgroundColor: "#dbb36e", borderRadius: 4 },
          { label: "Negative %", data: catCharts[1].series.negative, backgroundColor: "#f43f5e", borderRadius: 4 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { stacked: true, grid: { color: "rgba(255, 255, 255, 0.05)" } },
          y: { stacked: true, max: 100, ticks: { callback: v => v + "%" }, grid: { color: "rgba(255, 255, 255, 0.05)" } }
        },
        plugins: { legend: { position: "top" } }
      }
    });
    document.getElementById("takeaway-cat-1").textContent = catCharts[1].takeaway || "";
  } else {
    box1.style.display = "none";
  }
}

function renderRatingChart(data) {
  const box = document.getElementById("chart-box-rating");
  if (!data) { box.style.display = "none"; return; }
  box.style.display = "flex";

  destroyChart("rating");
  const ctx = document.getElementById("chart-rating").getContext("2d");
  charts["rating"] = new Chart(ctx, {
    type: "bar",
    data: {
      labels: data.labels,
      datasets: [{
        label: "Reviews",
        data: data.counts,
        backgroundColor: "#fbbf24",
        borderRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false } },
        y: { beginAtZero: true, grid: { color: "rgba(255, 255, 255, 0.05)" } }
      }
    }
  });

  document.getElementById("takeaway-rating").textContent = data.takeaway || "";
}

function renderTrendChart(data) {
  const box = document.getElementById("chart-box-trend");
  if (!data) { box.style.display = "none"; return; }
  box.style.display = "flex";

  destroyChart("trend");
  const ctx = document.getElementById("chart-trend").getContext("2d");
  charts["trend"] = new Chart(ctx, {
    type: "line",
    data: {
      labels: data.periods,
      datasets: [
        { label: "Positive %", data: data.positive, borderColor: "#10b981", backgroundColor: "rgba(16, 185, 129, 0.12)", fill: true, tension: 0.35, pointBackgroundColor: "#10b981", pointRadius: 4 },
        { label: "Neutral %", data: data.neutral, borderColor: "#818cf8", tension: 0.35, pointBackgroundColor: "#818cf8", pointRadius: 3 },
        { label: "Negative %", data: data.negative, borderColor: "#f43f5e", backgroundColor: "rgba(244, 63, 94, 0.12)", fill: true, tension: 0.35, pointBackgroundColor: "#f43f5e", pointRadius: 4 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { grid: { color: "rgba(255, 255, 255, 0.05)" } },
        y: { min: 0, max: 100, ticks: { callback: v => v + "%" }, grid: { color: "rgba(255, 255, 255, 0.05)" } }
      },
      plugins: { legend: { position: "top" } }
    }
  });

  document.getElementById("takeaway-trend").textContent = data.takeaway || "";
}

function renderTopCategoriesChart(data) {
  const box = document.getElementById("chart-box-top-categories");
  if (!data) { box.style.display = "none"; return; }
  box.style.display = "flex";

  destroyChart("top-categories");
  const ctx = document.getElementById("chart-top-categories").getContext("2d");
  charts["top-categories"] = new Chart(ctx, {
    type: "bar",
    data: {
      labels: data.positive_labels,
      datasets: [
        { label: "Positive Volume", data: data.positive_counts, backgroundColor: "#10b981", borderRadius: 5 },
        { label: "Negative Volume", data: data.negative_counts, backgroundColor: "#f43f5e", borderRadius: 5 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: "y",
      plugins: { legend: { position: "top" } },
      scales: {
        x: { beginAtZero: true, grid: { color: "rgba(255, 255, 255, 0.05)" } },
        y: { grid: { display: false } }
      }
    }
  });

  document.getElementById("takeaway-top-categories").textContent = data.takeaway || "";
}

function renderHeatmap(data) {
  const box = document.getElementById("chart-box-heatmap");
  const container = document.getElementById("heatmap-render-area");
  if (!data || !container) { box.style.display = "none"; return; }
  box.style.display = "flex";

  document.getElementById("title-heatmap").textContent = data.title;
  let html = `<table class="matrix-table"><thead><tr><th>${escapeHtml(data.col_y_name)} \\ ${escapeHtml(data.col_x_name)}</th>`;
  data.x_labels.forEach(x => { html += `<th>${escapeHtml(x)}</th>`; });
  html += `</tr></thead><tbody>`;

  const maxVal = Math.max(...data.matrix.flat(), 1);

  data.y_labels.forEach((y, rowIdx) => {
    html += `<tr><td style="font-weight:600; text-align:left; color:#c4b5fd;">${escapeHtml(y)}</td>`;
    data.x_labels.forEach((x, colIdx) => {
      const val = data.matrix[rowIdx][colIdx] || 0;
      const intensity = (val / maxVal).toFixed(2);
      const bg = val === 0 ? "rgba(255, 255, 255, 0.02)" : `rgba(244, 63, 94, ${Math.max(0.18, intensity * 0.85)})`;
      const textColor = intensity > 0.4 ? "#ffffff" : "#fca5a5";
      html += `<td style="background-color:${bg}; color:${textColor};" title="${val} negative reviews on ${escapeHtml(y)} - ${escapeHtml(x)}">${val}</td>`;
    });
    html += `</tr>`;
  });

  html += `</tbody></table>`;
  container.innerHTML = html;
  document.getElementById("takeaway-heatmap").textContent = data.takeaway || "";
}

function renderConfusionMatrix(data) {
  const box = document.getElementById("chart-box-confusion");
  const container = document.getElementById("confusion-render-area");
  if (!data || !container) { box.style.display = "none"; return; }
  box.style.display = "flex";

  document.getElementById("confusion-acc-badge").textContent = `${data.accuracy}% Accuracy`;

  let html = `<table class="matrix-table"><thead><tr><th>Actual \\ Predicted</th>`;
  data.labels.forEach(l => { html += `<th>${l}</th>`; });
  html += `</tr></thead><tbody>`;

  data.labels.forEach((act, rowIdx) => {
    html += `<tr><td style="font-weight:600; text-align:left; color:#c4b5fd;">${act}</td>`;
    data.labels.forEach((pred, colIdx) => {
      const val = data.matrix[rowIdx][colIdx] || 0;
      const isDiag = rowIdx === colIdx;
      const bg = isDiag ? "rgba(16, 185, 129, 0.28)" : (val > 0 ? "rgba(244, 63, 94, 0.22)" : "rgba(255, 255, 255, 0.02)");
      const color = isDiag ? "#34d399" : (val > 0 ? "#fb7185" : "#64748b");
      html += `<td style="background-color:${bg}; color:${color};" title="${act} -> ${pred}: ${val}">${val}</td>`;
    });
    html += `</tr>`;
  });

  html += `</tbody></table>`;
  container.innerHTML = html;
  document.getElementById("takeaway-confusion").textContent = data.takeaway || "";
}

function renderKeywords(data) {
  const box = document.getElementById("chart-box-keywords");
  if (!data) { box.style.display = "none"; return; }
  box.style.display = "flex";

  const praisesList = document.getElementById("praises-tag-list");
  const complaintsList = document.getElementById("complaints-tag-list");
  praisesList.innerHTML = "";
  complaintsList.innerHTML = "";

  (data.praises || []).forEach(p => {
    const el = document.createElement("div");
    el.className = "tag-item";
    el.innerHTML = `<span class="tag-term" style="color:#34d399;">${p.term}</span><span class="tag-count">${p.count}</span>`;
    praisesList.appendChild(el);
  });

  (data.complaints || []).forEach(c => {
    const el = document.createElement("div");
    el.className = "tag-item";
    el.innerHTML = `<span class="tag-term" style="color:#fb7185;">${c.term}</span><span class="tag-count">${c.count}</span>`;
    complaintsList.appendChild(el);
  });

  document.getElementById("takeaway-keywords").textContent = data.takeaway || "";
}

function renderNumericCharts(numericList) {
  const box = document.getElementById("chart-box-numeric");
  if (!numericList || numericList.length === 0) {
    box.style.display = "none";
    return;
  }
  box.style.display = "flex";

  const item = numericList[0];
  document.getElementById("title-numeric").textContent = `Average ${item.column} vs Sentiment`;

  destroyChart("numeric");
  const ctx = document.getElementById("chart-numeric").getContext("2d");
  charts["numeric"] = new Chart(ctx, {
    type: "bar",
    data: {
      labels: item.labels,
      datasets: [{
        label: `Mean ${item.column}`,
        data: item.averages,
        backgroundColor: ["#10b981", "#dbb36e", "#f43f5e"],
        borderRadius: 5
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false } },
        y: { beginAtZero: true, grid: { color: "rgba(255, 255, 255, 0.05)" } }
      }
    }
  });

  document.getElementById("takeaway-numeric").textContent = item.takeaway || "";
}

// --------------------------------------------------------------------------
// AI Insights Section
// --------------------------------------------------------------------------

function renderAiInsights(insights) {
  if (!insights) return;

  document.getElementById("insight-overall-sentence").textContent = insights.overall_sentence || "";
  document.getElementById("insight-best-performer").textContent = insights.best_performer || "N/A";
  document.getElementById("insight-worst-performer").textContent = insights.worst_performer || "N/A";
  document.getElementById("insight-label-mismatch").textContent = insights.label_mismatch || "N/A";

  document.getElementById("insight-top-praises").textContent = (insights.top_3_praises || []).join(", ") || "None";
  document.getElementById("insight-top-complaints").textContent = (insights.top_3_complaints || []).join(", ") || "None";

  const recList = document.getElementById("insight-recommendations-list");
  recList.innerHTML = "";
  (insights.recommendations || []).forEach(rec => {
    const li = document.createElement("li");
    li.textContent = rec;
    recList.appendChild(li);
  });
}

// --------------------------------------------------------------------------
// Review Explorer Table
// --------------------------------------------------------------------------

function populateReviewTable(data) {
  currentPage = 1;
  maxPage = 1;
  document.getElementById("table-search").value = "";
  document.getElementById("filter-sentiment").value = "all";

  const filter = document.getElementById("filter-category");
  filter.replaceChildren(new Option(data.review_segment_column ? `All ${data.review_segment_column}` : "All segments", ""));
  for (const segment of data.review_segments || []) filter.add(new Option(segment, segment));
  filter.parentElement.style.display = data.review_segments?.length ? "" : "none";

  const head = document.getElementById("table-head-row");
  const textColumn = currentDetectedCols?.text_column;
  const columns = data.review_display_columns || data.display_columns.filter(column => column !== textColumn).slice(0, 3);
  head.replaceChildren();
  ["#", "Review", "Predicted sentiment", "Confidence", ...columns].forEach(label => {
    const cell = document.createElement("th");
    cell.textContent = label;
    head.appendChild(cell);
  });
  fetchReviewPage();
}

function applyTableFilters() {
  currentPage = 1;
  fetchReviewPage();
}

async function fetchReviewPage() {
  if (!currentSessionId) return;
  reviewRequest?.abort();
  const request = new AbortController();
  reviewRequest = request;
  const query = new URLSearchParams({
    session_id: currentSessionId,
    page: currentPage,
    page_size: rowsPerPage,
    search: document.getElementById("table-search").value.trim().slice(0, 512),
    segment: document.getElementById("filter-category").value
  });
  const sentiment = document.getElementById("filter-sentiment").value;
  if (sentiment !== "all") query.set("sentiment", sentiment);

  try {
    const result = await apiJson(`/api/reviews?${query}`, { signal: request.signal });
    if (request !== reviewRequest) return;
    currentPage = result.page;
    renderTablePage(result.rows, result.total);
  } catch (error) {
    if (error.name !== "AbortError") {
      document.getElementById("pagination-info").textContent = error.message;
    }
  }
}

function renderTablePage(pageItems, total) {
  const tbody = document.getElementById("table-body");
  if (!tbody) return;
  tbody.innerHTML = "";

  const startIdx = (currentPage - 1) * rowsPerPage;
  const endIdx = Math.min(startIdx + rowsPerPage, total);

  if (pageItems.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4" style="color: #64748b;">No matching reviews found.</td></tr>`;
  } else {
    const extraThs = Array.from(document.querySelectorAll("#table-head-row th")).slice(4);
    const extraColNames = extraThs.map(th => th.textContent);

    pageItems.forEach((row, idx) => {
      const tr = document.createElement("tr");
      const sent = row.predicted_sentiment.toLowerCase();
      const confPct = Math.round(row.confidence * 100);

      let extraTds = "";
      extraColNames.forEach(colName => {
        const val = row[colName] !== undefined && row[colName] !== null ? row[colName] : "—";
        extraTds += `<td>${escapeHtml(String(val))}</td>`;
      });

      tr.innerHTML = `
        <td style="color:#64748b; font-family:'JetBrains Mono',monospace;">${startIdx + idx + 1}</td>
        <td class="review-text-cell">${escapeHtml(row.review)}</td>
        <td><span class="sentiment-badge badge-${sent}">${sent}</span></td>
        <td class="confidence-bar-cell">${confPct}%</td>
        ${extraTds}
      `;
      tbody.appendChild(tr);
    });
  }

  maxPage = Math.ceil(total / rowsPerPage) || 1;
  document.getElementById("pagination-info").textContent = total > 0 
    ? `Showing ${startIdx + 1} to ${endIdx} of ${total.toLocaleString()} entries`
    : "No entries to display";
  document.getElementById("page-indicator").textContent = `Page ${currentPage} of ${maxPage}`;

  document.getElementById("btn-page-prev").disabled = currentPage <= 1;
  document.getElementById("btn-page-next").disabled = currentPage >= maxPage;
}

function escapeHtml(str) {
  if (!str) return "";
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// --------------------------------------------------------------------------
// Export Dashboard as Image / Snapshot
// --------------------------------------------------------------------------

async function exportDashboardSnapshot() {
  const element = document.getElementById("printable-dashboard");
  if (!element) return;
  if (typeof html2canvas === "undefined") {
    try {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/static/vendor/html2canvas.min.js";
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    } catch {
      window.print();
      return;
    }
  }

  const btn = document.getElementById("btn-export-dashboard");
  const origText = btn.innerHTML;
  btn.innerHTML = "Generating Image...";
  btn.disabled = true;

  html2canvas(element, {
    scale: 2,
    useCORS: true,
    backgroundColor: "#080914"
  }).then(canvas => {
    const link = document.createElement("a");
    link.download = `ReviewSense_Dashboard_${new Date().toISOString().slice(0, 10)}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    btn.innerHTML = origText;
    btn.disabled = false;
  }).catch(err => {
    console.error("Export dashboard error:", err);
    window.print();
    btn.innerHTML = origText;
    btn.disabled = false;
  });
}
