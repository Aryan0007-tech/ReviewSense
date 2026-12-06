const aspectPanel = document.getElementById("aspect-panel");
const aspectChoices = document.getElementById("aspect-choices");
const aspectFilters = document.getElementById("aspect-filters");
const evidenceList = document.getElementById("aspect-evidence");
const aspectStatus = document.getElementById("aspect-status");
const aspectLabels = {positive: "Liked", negative: "Disliked", neutral: "Neutral / unclear"};
let aspectDataset;
let selectedAspect;
let aspectLabel;
let evidenceController;
let evidencePage = 1;

function renderAspects(data) {
  evidenceController?.abort();
  aspectDataset = data;
  const items = data.dashboard.aspects || [];
  aspectChoices.replaceChildren();
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.aspect = item.name;
    button.textContent = item.name + " · " + item.total.toLocaleString();
    button.addEventListener("click", () => selectAspect(item));
    aspectChoices.appendChild(button);
  }
  document.getElementById("aspect-detail").hidden = !items.length;
  document.getElementById("aspect-empty").hidden = Boolean(items.length);
  if (items.length) selectAspect(items.find(item => item.name === "Battery") || items[0]);
  else selectedAspect = null;
}

function selectAspect(item) {
  selectedAspect = item;
  document.getElementById("aspect-title").textContent = item.name;
  document.getElementById("aspect-count").textContent = item.total.toLocaleString() + " mentions";
  for (const button of aspectChoices.children) {
    button.setAttribute("aria-pressed", String(button.dataset.aspect === item.name));
  }
  aspectFilters.replaceChildren();
  for (const [label, name] of Object.entries(aspectLabels)) {
    const count = item.counts[label];
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.label = label;
    button.textContent = name + " · " + count.toLocaleString() + " (" + (100 * count / item.total).toFixed(1) + "%)";
    button.addEventListener("click", () => selectPolarity(label));
    aspectFilters.appendChild(button);
  }
  selectPolarity(Object.keys(aspectLabels).find(label => item.counts[label]));
}

function selectPolarity(label) {
  aspectLabel = label;
  for (const button of aspectFilters.children) {
    button.setAttribute("aria-pressed", String(button.dataset.label === label));
  }
  evidencePage = 1;
  getAspectEvidence();
}

async function getAspectEvidence() {
  evidenceController?.abort();
  if (!selectedAspect || aspectPanel.hidden) return;
  const controller = new AbortController();
  evidenceController = controller;
  evidenceList.replaceChildren();
  const prev = document.getElementById("aspect-prev");
  const next = document.getElementById("aspect-next");
  prev.disabled = next.disabled = true;
  if (!selectedAspect.counts[aspectLabel]) {
    aspectStatus.textContent = "No " + aspectLabel + " mentions of " + selectedAspect.name.toLowerCase() + ".";
    return;
  }
  aspectStatus.textContent = "Loading reviews…";
  const pageSize = 5;
  const query = new URLSearchParams({session_id: aspectDataset.session_id, aspect: selectedAspect.name,
    sentiment: aspectLabel, page: evidencePage, page_size: pageSize});
  try {
    const result = await apiJson("/api/aspect-reviews?" + query, {signal: controller.signal});
    if (controller.signal.aborted) return;
    evidencePage = result.page;
    for (const record of result.records) {
      const article = document.createElement("article");
      const heading = document.createElement("h3");
      heading.textContent = "Review row " + record.row.toLocaleString();
      const quote = document.createElement("blockquote");
      // Python offsets count Unicode code points, including emoji before the matching clause.
      const chars = Array.from(record.review);
      const mark = document.createElement("mark");
      mark.textContent = chars.slice(record.start, record.end).join("");
      quote.append(chars.slice(0, record.start).join(""), mark, chars.slice(record.end).join(""));
      article.append(heading, quote);
      evidenceList.appendChild(article);
    }
    const pages = Math.ceil(result.total / pageSize);
    aspectStatus.textContent = "Page " + evidencePage + " of " + pages;
    prev.disabled = evidencePage <= 1;
    next.disabled = evidencePage >= pages;
  } catch (error) {
    if (!controller.signal.aborted) aspectStatus.textContent = error.message;
  }
}

document.getElementById("aspect-prev").onclick = () => { evidencePage--; getAspectEvidence(); };
document.getElementById("aspect-next").onclick = () => { evidencePage++; getAspectEvidence(); };
