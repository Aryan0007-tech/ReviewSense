function exploreSentiment(sentiment) {
  document.getElementById("filter-sentiment").value = sentiment;
  document.getElementById("table-search").value = "";
  document.getElementById("filter-category").value = "";
  applyTableFilters();
  location.hash = "explorer";
}

function initWorkspace() {
  const sidebar = document.getElementById("side");
  const toggle = document.getElementById("side-toggle");
  const smallScreen = matchMedia("(max-width: 760px)");
  const links = [...sidebar.querySelectorAll("[data-nav]")];
  const main = document.getElementById("workspace-main");
  const legacy = { "upload-reviews": "upload", "summary-cards": "overview", "review-explorer": "explorer" };

  function syncMenu() {
    const open = document.body.classList.contains("menu-open");
    sidebar.inert = smallScreen.matches && !open;
    const expanded = smallScreen.matches ? open : !document.body.classList.contains("compact");
    toggle.setAttribute("aria-expanded", String(expanded));
  }
  function closeMenu() {
    document.body.classList.remove("menu-open");
    syncMenu();
  }
  function selectView(moveFocus) {
    const hash = location.hash.slice(1);
    const selected = links.find(link => link.dataset.nav === (legacy[hash] || hash)) || links[0];
    const key = selected.dataset.nav;
    for (const link of links) {
      if (link === selected) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    for (const view of main.querySelectorAll("[data-view]")) view.hidden = view.dataset.view !== key;
    if (key === "aspects" && selectedAspect) getAspectEvidence();
    const title = selected.getAttribute("aria-label");
    document.getElementById("view-title").textContent = title;
    document.getElementById("breadcrumb").textContent = title;
    document.getElementById("upload-link").hidden = key === "upload";
    document.title = title + " · ReviewSense";
    closeMenu();
    if (moveFocus) main.focus({preventScroll: true});
    window.scrollTo({top: 0, behavior: "instant"});
    requestAnimationFrame(() => {
      for (const chart of Object.values(charts)) if (chart?.canvas?.offsetWidth) chart.resize();
    });
  }

  toggle.addEventListener("click", () => {
    document.body.classList.toggle(smallScreen.matches ? "menu-open" : "compact");
    syncMenu();
    if (smallScreen.matches && !sidebar.inert) sidebar.querySelector('[aria-current="page"]').focus();
  });
  sidebar.addEventListener("click", event => {
    if (event.target.closest("[data-nav]") && smallScreen.matches) {
      closeMenu();
      main.focus({preventScroll: true});
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && document.body.classList.contains("menu-open")) {
      closeMenu();
      toggle.focus();
    }
  });
  document.addEventListener("click", event => {
    if (!sidebar.contains(event.target) && !toggle.contains(event.target)) closeMenu();
  });
  smallScreen.addEventListener("change", closeMenu);
  window.addEventListener("hashchange", () => selectView(true));
  document.querySelector(".skip-work").addEventListener("click", event => {
    event.preventDefault();
    main.focus();
  });
  document.getElementById("print-report").addEventListener("click", () => window.print());
  document.getElementById("workspace-status").textContent = "Loading sample reviews…";
  for (const button of main.querySelectorAll("[data-sentiment]")) {
    button.addEventListener("click", () => exploreSentiment(button.dataset.sentiment));
  }
  selectView(false);
}

function updateWorkspace(data) {
  document.body.classList.add("data-ready");
  document.getElementById("workspace-status").textContent = "";
  document.getElementById("dataset-name").textContent = data.filename;
  document.getElementById("trend-note").hidden = Boolean(data.dashboard.trend_chart);
  const report = document.getElementById("report-body");
  report.replaceChildren();
  document.getElementById("report-file").textContent = data.filename;
  const append = (tag, value) => {
    const element = document.createElement(tag);
    element.textContent = value;
    report.appendChild(element);
  };
  renderAspects(data);
  const metrics = data.dashboard.summary_cards;
  const net = 100 * (metrics.positive_count - metrics.negative_count) / metrics.total_reviews;
  document.getElementById("net-sentiment").textContent = net.toLocaleString(undefined, {
    maximumFractionDigits: 1, signDisplay: "exceptZero"
  });
  append("h3", "Sentiment breakdown");
  append("p", metrics.total_reviews.toLocaleString() + " analyzed reviews");
  const table = document.createElement("table");
  const header = table.createTHead().insertRow();
  for (const title of ["Sentiment", "Reviews", "Share"]) {
    const th = document.createElement("th");
    th.textContent = title;
    header.appendChild(th);
  }
  const bars = document.getElementById("sentiment-bars");
  bars.replaceChildren();
  const body = table.createTBody();
  for (const label of ["Positive", "Neutral", "Negative"]) {
    const key = label.toLowerCase();
    const bar = document.createElement("button");
    bar.type = "button";
    bar.className = "sentiment-row " + key;
    const name = document.createElement("span");
    name.textContent = label;
    const track = document.createElement("span");
    track.className = "bar-track";
    const fill = document.createElement("span");
    fill.style.width = metrics["pct_" + key] + "%";
    track.appendChild(fill);
    const number = document.createElement("span");
    number.textContent = metrics["pct_" + key] + "%";
    bar.append(name, track, number);
    bar.addEventListener("click", () => exploreSentiment(key));
    bars.appendChild(bar);
    const row = body.insertRow();
    for (const value of [label, metrics[key + "_count"].toLocaleString(), metrics["pct_" + key] + "%"]) {
      row.insertCell().textContent = value;
    }
  }
  report.appendChild(table);
  if (metrics.avg_rating != null) append("p", "Average rating: " + metrics.avg_rating + " / 5");
  append("h3", "Findings");
  append("p", data.dashboard.ai_insights.overall_sentence);
  for (const chart of [data.dashboard.rating_chart, data.dashboard.trend_chart, data.dashboard.keywords_chart]) {
    if (chart?.takeaway) append("p", chart.takeaway);
  }
  if (data.dashboard.aspects?.length) {
    append("h3", "Most mentioned aspects");
    for (const aspect of data.dashboard.aspects.slice(0, 5)) {
      const count = aspect.counts;
      append("p", aspect.name + " · " + aspect.total + " mentions (" + count.positive + " positive, " +
        count.negative + " negative, " + count.neutral + " neutral or unclear)");
    }
  }
  const actions = data.dashboard.ai_insights.recommendations;
  if (actions?.length) {
    append("h3", "Recommended actions");
    const list = document.createElement("ul");
    for (const text of actions) {
      const item = document.createElement("li");
      item.textContent = text;
      list.appendChild(item);
    }
    report.appendChild(list);
  }
}
