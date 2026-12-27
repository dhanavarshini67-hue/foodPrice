"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const FILTERS = ["year", "month", "state", "city", "commodity"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const COLORS = ["#FF4FD8", "#FFC857", "#B388FF", "#5EF2C2", "#FFB86B", "#FF6BAA"];
const state = { filters: {}, compare: [], charts: null, page: "overview", shown: [],
                table: { page: 1, sort: "", dir: "asc", q: "" }, run: 0 };

const esc = (v) => String(v ?? "—").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function query(extra = {}) {
  const p = new URLSearchParams();
  Object.entries({ ...state.filters, ...extra }).forEach(([k, v]) => v !== "" && p.set(k, v));
  return p.toString();
}
async function api(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}
function message(text) {
  $("#message").textContent = text || "";
  $("#message").hidden = !text;
}

/* ---------- filters ---------- */
const picked = () => Object.fromEntries(FILTERS.map((k) => [k, $(`#f-${k}`).value]).filter(([, v]) => v));

async function loadFilters(choices = state.filters) {
  const options = await api(`/api/filters?${new URLSearchParams(choices)}`);
  FILTERS.forEach((key) => {
    const label = (v) => (key === "month" ? MONTHS[v - 1] : v);
    $(`#f-${key}`).innerHTML = `<option value="">All</option>` +
      options[key].map((v) => `<option value="${esc(v)}">${esc(label(v))}</option>`).join("");
    $(`#f-${key}`).value = choices[key] || "";
  });
  $$(".compare-add").forEach((el) => {
    el.innerHTML = `<option value="">+ Add commodity</option>` +
      options.commodity.map((c) => `<option>${esc(c)}</option>`).join("");
  });
}
function showActive() {
  $("#active").innerHTML = Object.entries(state.filters).filter(([, v]) => v).map(([k, v]) => {
    const text = k === "month" ? MONTHS[v - 1] : v;
    return `<button class="chip" data-key="${k}">${k}: ${esc(text)} ✕</button>`;
  }).join("") || "<span class='chip'>No filters: showing all data</span>";
}
async function applyFilters(filters) {
  state.filters = filters;
  state.table.page = 1;
  await refresh();
}

/* ---------- KPI cards ---------- */
function sparkline(values, color) {
  const v = (values || []).filter((x) => x !== null);
  if (v.length < 2) return "<svg class='spark'></svg>";
  const min = Math.min(...v), span = Math.max(...v) - min || 1;
  const pts = v.map((y, i) => `${(i / (v.length - 1)) * 200},${32 - ((y - min) / span) * 28}`).join(" ");
  return `<svg class="spark" viewBox="0 0 200 36" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"/></svg>`;
}
function renderKpis(k) {
  const s = k.spark || {};
  const cards = [
    ["Average Food Price (₹/kg)", k.avg_price, "₹", "", `${(k.records || 0).toLocaleString()} records`, "🪙", s.avg_price],
    ["Highest Commodity Price (₹/kg)", k.highest?.value, "₹", "", k.highest?.name, "📈", s.highest],
    ["Lowest Commodity Price (₹/kg)", k.lowest?.value, "₹", "", k.lowest?.name, "📉", s.lowest],
    ["Average YoY Inflation (%)", k.yoy, "", "%", "Mean of recorded values", "🔥", s.yoy],
    ["Average MoM Change (%)", k.mom, "", "%", "Mean of recorded values", "🔁", s.mom],
    ["Total Commodities", k.commodities, "", "", "In current selection", "🧺", s.commodities],
  ];
  $("#kpis").innerHTML = cards.map(([title, value, pre, post, note, icon, spark], i) => `
    <article class="card kpi" style="--accent:${COLORS[i]};animation-delay:${i * 70}ms">
      <span class="icon">${icon}</span><h4>${title}</h4>
      <div class="value" data-value="${value ?? ""}" data-pre="${pre}" data-post="${post}" data-digits="${i === 5 ? 0 : 2}">—</div>
      <p>${esc(note)}</p>${sparkline(spark, COLORS[i])}
    </article>`).join("");
  $$(".value").forEach(countUp);
  $$(".kpi").forEach(tilt);
}
function countUp(el) {
  if (el.dataset.value === "") return;
  const { pre, post } = el.dataset, end = +el.dataset.value, digits = +el.dataset.digits;
  const show = (v) => (el.textContent = `${pre}${v.toFixed(digits)}${post}`);
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, Math.max(0, (now - start) / 800));
    show(end * (1 - (1 - t) ** 3));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function tilt(card) {
  card.addEventListener("mousemove", (e) => {
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    card.style.transform = `rotateX(${-y * 10}deg) rotateY(${x * 10}deg) translateY(-6px)`;
  });
  card.addEventListener("mouseleave", () => (card.style.transform = ""));
}

/* ---------- charts ---------- */
function layout(extra = {}) {
  const axis = { gridcolor: "rgba(255,255,255,.08)", zerolinecolor: "rgba(255,255,255,.25)", automargin: true };
  return { paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
    font: { color: "#F6E9FA", family: "Inter, Segoe UI, sans-serif", size: 12 },
    margin: { l: 50, r: 16, t: 16, b: 44 }, colorway: COLORS, legend: { orientation: "h", y: -0.2 },
    hoverlabel: { bgcolor: "#33103F" }, ...extra,
    xaxis: { ...axis, ...extra.xaxis }, yaxis: { ...axis, ...extra.yaxis } };
}
const gradient = (values) => ({ color: values, colorscale: [[0, "#FFC857"], [1, "#FF4FD8"]],
                                line: { color: "rgba(255,255,255,.45)", width: 1 } });
const bar = (d, hover = "₹%{y:.2f}") => [{ type: "bar", x: d.x, y: d.y, marker: gradient(d.y),
  hovertemplate: `%{x}<br>${hover}<extra></extra>` }];
const hbar = (d, hover, colors) => [{ type: "bar", orientation: "h", x: d.y, y: d.x,
  marker: colors ? { color: colors } : gradient(d.y), hovertemplate: `%{y}<br>${hover}<extra></extra>` }];
const line = (d, color, fill) => [{ type: "scatter", mode: "lines+markers", x: d.x, y: d.y,
  fill: fill ? "tozeroy" : "none", fillcolor: "rgba(179,136,255,.18)",
  line: { color, width: 3, shape: "spline", smoothing: 0.7 }, marker: { size: 6 },
  hovertemplate: "%{x|%b %Y}<br>%{y:.2f}<extra></extra>" }];
const reversed = { yaxis: { autorange: "reversed" } };

const CHARTS = {
  trend: (c) => [c.trend.series.map((s) => ({ type: "scatter", mode: "lines+markers", name: s.name, x: c.trend.x, y: s.y,
    line: { shape: "spline", smoothing: 0.6, width: 2.5 }, marker: { size: 5 },
    hovertemplate: "%{x|%b %Y}<br>₹%{y:.2f}" })), { showlegend: true }],
  yearly: (c) => [bar(c.yearly), { xaxis: { type: "category" } }],
  top: (c) => [hbar(c.top, "₹%{x:.2f}", c.top.x.map((_, i) => (i ? "#8E5BD9" : "#5EF2C2"))), reversed],
  category: (c) => [[{ type: "pie", hole: 0.62, labels: c.category.labels, values: c.category.values,
    customdata: c.category.price, textinfo: "percent", pull: 0.025,
    marker: { colors: COLORS, line: { color: "#17061F", width: 3 } },
    hovertemplate: "%{label}<br>%{percent} of records<br>Average ₹%{customdata:.2f}<extra></extra>" }], {}],
  inflation: (c) => [line(c.inflation, "#FFC857"), {}],
  mom: (c) => [[{ type: "bar", x: c.mom.x, y: c.mom.y,
    marker: { color: c.mom.y.map((v) => (v >= 0 ? "#FF4FD8" : "#FFC857")) },
    hovertemplate: "%{x|%b %Y}<br>%{y:+.2f}%<extra></extra>" }], {}],
  state: (c) => [hbar(c.state, "₹%{x:.2f}"), reversed],
  market: (c) => [bar(c.market), {}],
  range: (c) => [["min", "avg", "max"].map((k, i) => ({ type: "bar", name: `${k[0].toUpperCase()}${k.slice(1)} price`,
    x: c.range.x, y: c.range[k], marker: { color: COLORS[[2, 0, 1][i]] }, hovertemplate: "%{x}<br>₹%{y:.2f}" })),
    { barmode: "group", showlegend: true, legend: { orientation: "h", y: 1.12 } }],
  index: (c) => [line(c.index, "#B388FF", true), {}],
  topinfl: (c) => c.topinfl.x.length
    ? [hbar(c.topinfl, "%{x:+.2f}%"), { ...reversed, xaxis: { title: `% change, ${c.topinfl.label}` } }]
    : [[], note("No earlier year available for comparison")],
  heatmap: (c) => [[{ type: "heatmap", x: c.heatmap.x, y: c.heatmap.y, z: c.heatmap.z, customdata: c.heatmap.price,
    colorscale: [[0, "#33103F"], [0.45, "#6B2180"], [0.7, "#FF4FD8"], [1, "#FFC857"]], zmid: 100,
    hovertemplate: "%{y}, %{x}<br>₹%{customdata:.2f}<br>Index %{z:.1f}<extra></extra>" }],
    { yaxis: { autorange: "reversed", dtick: 1, tickfont: { size: 10 } } }],
  volatility: (c) => c.volatility.x.length
    ? [[{ ...hbar(c.volatility, "")[0], customdata: c.volatility.std,
          hovertemplate: "%{y}<br>CV %{x:.1f}%<br>Std dev ₹%{customdata:.2f}<extra></extra>" }], reversed]
    : [[], note("Select at least two months")],
  growth: (c) => c.growth.x.length
    ? [c.growth.series.map((s) => ({ type: "bar", name: s.name, x: c.growth.x, y: s.y, hovertemplate: "%{x}<br>%{y:+.2f}%" })),
       { barmode: "group", showlegend: true, xaxis: { type: "category" } }]
    : [[], note("No earlier year available for comparison")],
  surface: (c) => {
    const s = c.surface;
    const scene = { xaxis: { title: "Month", tickvals: s.x, ticktext: s.x.map((m) => MONTHS[m - 1]) },
      yaxis: { title: "Year", tickvals: s.y }, zaxis: { title: "₹/kg" }, camera: { eye: { x: 1.6, y: -1.6, z: 0.9 } } };
    const flat = s.x.length < 2 || s.y.length < 2;  // a surface needs a 2 x 2 grid
    const trace = flat
      ? { type: "scatter3d", mode: "markers", x: s.y.flatMap(() => s.x), y: s.y.flatMap((y) => s.x.map(() => y)),
          z: s.z.flat(), marker: { color: s.z.flat(), size: 6 } }
      : { type: "surface", x: s.x, y: s.y, z: s.z, colorscale: [[0, "#B388FF"], [0.5, "#FF4FD8"], [1, "#FFC857"]] };
    return [[trace], { scene, margin: { l: 0, r: 0, t: 0, b: 0 } }];
  },
};
function note(text) {
  return { xaxis: { visible: false }, yaxis: { visible: false }, annotations: [{ text, showarrow: false, font: { size: 15 } }] };
}
function draw(id) {
  const el = document.getElementById(id);
  if (!window.Plotly || !state.charts) return Promise.resolve();
  if (state.charts.empty) {
    return Plotly.react(el, [], layout(note("No data for these filters")), { responsive: true, displaylogo: false });
  }
  const [traces, extra] = CHARTS[id](state.charts);
  return Plotly.react(el, traces, layout(extra), { responsive: true, displaylogo: false });
}
const visibleCharts = () => $$(`#page-${state.page} .plot`).map((el) => el.id);
const drawVisible = () => visibleCharts().forEach(draw);

async function exportChart(id) {
  if (!window.Plotly) return;
  // draw off-screen with a solid background so hidden charts export correctly too
  const holder = document.createElement("div");
  holder.style.cssText = "position:absolute;left:-9999px;width:1200px;height:700px";
  document.body.appendChild(holder);
  const source = document.getElementById(id);
  const title = source.closest(".card").querySelector("h3").textContent;
  const [traces, extra] = CHARTS[id](state.charts);
  await Plotly.newPlot(holder, traces, layout({ ...extra, paper_bgcolor: "#17061F", plot_bgcolor: "#17061F",
    title: { text: `${title} (simulated data)` }, margin: { l: 60, r: 30, t: 60, b: 60 } }));
  await Plotly.downloadImage(holder, { format: "png", width: 1200, height: 700, filename: id });
  Plotly.purge(holder);
  holder.remove();
}

/* ---------- insights, compare, table ---------- */
function renderInsights(items) {
  $("#insights").innerHTML = items.map((i) =>
    `<div class="card"><small>${esc(i.title)}</small><b>${esc(i.value)}</b><span>${esc(i.detail)}</span></div>`).join("")
    || "<div class='card'>No data for these filters.</div>";
}
function renderCompare() {
  $$(".compare-chips").forEach((el) => {
    el.innerHTML = (state.shown || []).map((c) => `<button class="chip" data-compare="${esc(c)}">${esc(c)} ✕</button>`).join("");
  });
}
async function loadCharts() {
  const data = await api(`/api/charts?${query({ compare: state.compare.join("|") })}`);
  state.charts = data;
  state.shown = data.compare || [];  // state.compare holds only the user's own picks
  renderCompare();
  drawVisible();
}
async function loadTable() {
  const t = state.table;
  const data = await api(`/api/data?${query({ page: t.page, sort: t.sort, dir: t.dir, q: t.q })}`);
  t.page = data.page;
  $("thead").innerHTML = "<tr>" + data.columns.map((c) =>
    `<th data-sort="${c}">${c} ${t.sort === c ? (t.dir === "asc" ? "▲" : "▼") : ""}</th>`).join("") + "</tr>";
  $("tbody").innerHTML = data.rows.map((r) =>
    "<tr>" + r.map((v) => `<td title="${esc(v)}">${esc(v)}</td>`).join("") + "</tr>").join("");
  $("#total").textContent = `${data.total.toLocaleString()} filtered records`;
  $("#pageinfo").textContent = `Page ${data.page} of ${data.pages}`;
  $("#prev").disabled = data.page <= 1;
  $("#next").disabled = data.page >= data.pages;
  $("#download").href = `/api/download?${query({ sort: t.sort, dir: t.dir, q: t.q })}`;
}
async function refresh() {
  const run = ++state.run;
  message("");
  try {
    await loadFilters();
    showActive();
    const [kpis, insights] = await Promise.all([api(`/api/kpis?${query()}`), api(`/api/insights?${query()}`)]);
    if (run !== state.run) return;  // a newer filter change has taken over
    renderKpis(kpis);
    renderInsights(insights);
    await Promise.all([loadCharts(), loadTable()]);
    if (!kpis.records) message("No records match these filters. Use Reset Filters.");
  } catch (err) {
    message(err.message);
  }
}

/* ---------- navigation and events ---------- */
function go(page) {
  state.page = page;
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === `page-${page}`));
  $$("nav button").forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  $("#section-name").textContent = $(`nav button[data-page="${page}"] span`).textContent;
  $("#filters").hidden = $("#active").hidden = page === "about";
  document.body.classList.remove("menu-open");
  drawVisible();
}
function bind() {
  $$("nav button").forEach((b) => b.addEventListener("click", () => go(b.dataset.page)));
  $("#toggle").addEventListener("click", () => {
    document.body.classList.toggle(innerWidth <= 760 ? "menu-open" : "collapsed");
    setTimeout(() => window.Plotly && visibleCharts().forEach((id) => Plotly.Plots.resize(id)), 350);
  });
  FILTERS.forEach((k) => $(`#f-${k}`).addEventListener("change", () => {
    const choices = picked();
    if (k === "state") delete choices.city;  // the old city may not belong to the new state
    loadFilters(choices).catch((e) => message(e.message));
  }));
  $("#apply").addEventListener("click", () => applyFilters(picked()));
  $("#reset").addEventListener("click", () => {
    state.filters = {}; state.compare = []; state.table = { page: 1, sort: "", dir: "asc", q: "" };
    $("#search").value = "";
    refresh();
  });
  $("#active").addEventListener("click", (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    const rest = { ...state.filters };
    delete rest[key];
    applyFilters(rest);
  });
  $$(".compare-add").forEach((el) => el.addEventListener("change", () => {
    if (el.value && !state.shown.includes(el.value)) state.compare = [...state.shown, el.value].slice(-6);
    el.value = "";
    loadCharts().catch((e) => message(e.message));
  }));
  document.addEventListener("click", (e) => {
    if (e.target.dataset.compare) {
      state.compare = state.shown.filter((c) => c !== e.target.dataset.compare);
      loadCharts().catch((err) => message(err.message));
    }
    if (e.target.dataset.chart && state.charts) exportChart(e.target.dataset.chart);
    if (e.target.dataset.sort) {
      const t = state.table, col = e.target.dataset.sort;
      t.dir = t.sort === col && t.dir === "asc" ? "desc" : "asc";
      t.sort = col; t.page = 1;
      loadTable().catch((err) => message(err.message));
    }
  });
  let timer;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.table.q = e.target.value; state.table.page = 1; loadTable().catch((x) => message(x.message)); }, 300);
  });
  $("#prev").addEventListener("click", () => { state.table.page--; loadTable(); });
  $("#next").addEventListener("click", () => { state.table.page++; loadTable(); });
  $("#export-all").addEventListener("click", async () => {
    if (!state.charts || state.charts.empty) return;
    for (const id of visibleCharts().length ? visibleCharts() : Object.keys(CHARTS)) await exportChart(id);
  });
  $("#print").addEventListener("click", async () => {
    document.body.classList.add("printing");
    $$(".page").forEach((p) => p.classList.add("active"));
    await Promise.all($$(".plot").map((el) => draw(el.id)));
    if (window.Plotly) await Promise.all($$(".plot").map((el) => Plotly.relayout(el, { width: 700 })));
    window.print();
    if (window.Plotly) await Promise.all($$(".plot").map((el) => Plotly.relayout(el, { width: null, autosize: true })));
    document.body.classList.remove("printing");
    go(state.page);
  });
}

/* ---------- background particles and parallax ---------- */
function particles() {
  const canvas = $("#particles"), ctx = canvas.getContext("2d");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  resize(); addEventListener("resize", resize);
  const dots = Array.from({ length: 45 }, () => ({ x: Math.random(), y: Math.random(), z: Math.random() + 0.3 }));
  let mouse = 0;
  addEventListener("mousemove", (e) => (mouse = e.clientX / innerWidth - 0.5));
  (function frame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    dots.forEach((d) => {
      d.y = (d.y - 0.0003 * d.z + 1) % 1;
      ctx.fillStyle = `rgba(255,79,216,${0.25 * d.z})`;
      ctx.beginPath();
      ctx.arc(d.x * canvas.width + mouse * 30 * d.z, d.y * canvas.height, 1.6 * d.z, 0, 7);
      ctx.fill();
    });
    requestAnimationFrame(frame);
  })();
}

(async function start() {
  bind();
  particles();
  go("overview");
  await refresh();
  if (!window.Plotly) message("Plotly.js could not load. Check your internet connection and refresh.");
  $("#loader").classList.add("done");
})();
