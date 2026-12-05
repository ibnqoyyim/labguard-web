// DQ-LG1 control centre: live updates over Server-Sent Events.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const COLOR = {
    ok: "#34d399", warn: "#fbbf24", danger: "#f87171", info: "#3b82f6",
    teal: "#22b8cf", muted: "#8fa3c4", line: "#22365c",
  };
  const OVERVIEW_POINTS = 60;
  const MAX_POINTS = 300;

  const PAGES = {
    overview: "Live system overview",
    analytics: "Environmental sensor analytics",
    alerts: "System alert history",
    camera: "DQ-LG1 camera monitoring",
  };

  const state = {
    history: [],
    limits: { temperature: 32, humidity: 70, gas: 450, battery: 20 },
    charts: {},
    alertSig: "",
    page: "overview",
  };

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clock = (iso) => iso.slice(11, 19);
  const stamp = (iso) => (iso ? iso.replace("T", " ") : "");
  const title = (s) => s.charAt(0) + s.slice(1).toLowerCase();

  // ---------- thresholds ----------
  function level(kind, v) {
    const L = state.limits;
    if (kind === "temperature") return v >= L.temperature ? ["danger", "High"] : v >= L.temperature - 2 ? ["warn", "Warm"] : ["ok", "Normal"];
    if (kind === "humidity") return v >= L.humidity ? ["danger", "High"] : v >= L.humidity - 5 ? ["warn", "Rising"] : ["ok", "Normal"];
    if (kind === "gas") return v >= L.gas ? ["danger", "Elevated"] : v >= L.gas - 100 ? ["warn", "Watch"] : ["ok", "Normal"];
    return v <= L.battery ? ["danger", "Low"] : v <= L.battery + 20 ? ["warn", "Draining"] : ["ok", "Good"];
  }

  const KPIS = [
    { id: "temperature", label: "Temperature", field: "temperature", unit: "°C", fmt: (v) => v.toFixed(1), gauge: (v) => (v / 40) * 100, foot: () => `Alert at ${state.limits.temperature} °C` },
    { id: "humidity", label: "Humidity", field: "humidity", unit: "%", fmt: (v) => v.toFixed(1), gauge: (v) => v, foot: () => `Alert at ${state.limits.humidity}%` },
    { id: "gas", label: "Gas sensor", field: "gas_level", unit: "", fmt: (v) => String(v), gauge: (v) => (v / 600) * 100, foot: () => `Alert at ${state.limits.gas}` },
    { id: "battery", label: "Battery", field: "battery", unit: "%", fmt: (v) => String(v), gauge: (v) => v, foot: () => `Alert at ${state.limits.battery}%` },
  ];

  function buildKpis() {
    $("#kpis").innerHTML = KPIS.map(
      (k) => `
      <div class="kpi" id="kpi-${k.id}">
        <div class="kpi-top"><span class="kpi-label">${k.label}</span><span class="kpi-badge">--</span></div>
        <div class="kpi-value"><span class="v">--</span><span class="kpi-unit">${k.unit}</span></div>
        <div class="gauge"><i style="width:0%"></i></div>
        <div class="kpi-foot">--</div>
      </div>`
    ).join("");
  }

  function renderKpis(r) {
    KPIS.forEach((k) => {
      const v = r[k.field];
      const [lvl, badge] = level(k.id, v);
      const el = $("#kpi-" + k.id);
      el.style.setProperty("--accent", COLOR[lvl]);
      $(".kpi-badge", el).textContent = badge;
      $(".v", el).textContent = k.fmt(v);
      $(".gauge i", el).style.width = Math.max(2, Math.min(100, k.gauge(v))) + "%";
      $(".kpi-foot", el).textContent = k.foot();
    });
  }

  // ---------- panels ----------
  const row = (label, text, cls) =>
    `<div class="row"><span class="row-label">${label}</span><span class="chip ${cls}"><i class="dot"></i>${esc(text)}</span></div>`;

  function renderNav(r, snap) {
    const live = snap.mode === "Live hardware";
    $("#nav-panel").innerHTML =
      row("Robot state", title(r.robot_status), r.robot_status === "PATROLLING" ? "ok" : "info") +
      row("Path", r.obstacle ? "Obstacle detected" : "Path clear", r.obstacle ? "warn" : "ok") +
      row("Operating mode", "Autonomous", "info") +
      row("Data source", live ? "Robot hardware" : "Simulated", live ? "ok" : "info");
  }

  function renderAlerts(alerts) {
    const box = $("#alert-list");
    if (!alerts.length) {
      box.innerHTML = `<div class="alert ok"><i class="dot"></i><div><b>All clear</b><span>No active alerts</span></div></div>`;
      return;
    }
    box.innerHTML = alerts
      .map((a) => `<div class="alert ${a.severity}"><i class="dot"></i><div><b>${esc(title(a.type))}</b><span>${esc(a.reading)}</span></div></div>`)
      .join("");
  }

  function setPill(id, text, cls) {
    const el = $(id);
    el.className = "pill " + cls;
    $("span", el).textContent = text;
  }

  function renderStatus(snap) {
    const live = snap.hardware_online;
    setPill("#mode-pill", live ? "Live hardware" : "Simulation mode", live ? "ok" : "info");
    setPill("#hw-pill", live ? "Hardware online" : "Hardware offline", live ? "ok" : "danger");
    const m = $("#side-mode");
    m.textContent = live ? "Live" : "Simulation";
    m.style.color = live ? "var(--ok)" : "var(--blue)";
    const h = $("#side-hw");
    h.textContent = live ? "Online" : "Offline";
    h.style.color = live ? "var(--ok)" : "var(--danger)";
    $("#last-update").textContent = clock(snap.reading.timestamp);

    const active = snap.counts ? snap.counts.active : 0;
    const badge = $("#nav-badge");
    badge.textContent = active;
    badge.hidden = active === 0;
  }

  // ---------- charts ----------
  const rgba = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  };

  function makeChart(id, color) {
    const canvas = $("#" + id);
    return new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels: [],
        datasets: [
          { label: "Reading", data: [], borderColor: color, backgroundColor: rgba(color, 0.12), fill: "start", tension: 0.35, borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 5 },
          { label: "Alert limit", data: [], borderColor: COLOR.danger, borderDash: [5, 5], borderWidth: 1.2, pointRadius: 0, pointHoverRadius: 0, fill: false },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 350 },
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { backgroundColor: "#15264a", borderColor: COLOR.line, borderWidth: 1, titleColor: "#e6edf7", bodyColor: "#b8c6e0", padding: 10 },
        },
        scales: {
          x: { grid: { display: false }, border: { color: COLOR.line }, ticks: { color: COLOR.muted, maxTicksLimit: 6, maxRotation: 0 } },
          y: { grid: { color: "rgba(34, 54, 92, 0.7)" }, border: { display: false }, ticks: { color: COLOR.muted } },
        },
      },
    });
  }

  function buildCharts() {
    Chart.defaults.font.family = '"Manrope", system-ui, sans-serif';
    state.charts = {
      "ov-temp": { chart: makeChart("ov-temp", COLOR.teal), key: "temperature", limit: "temperature", n: OVERVIEW_POINTS },
      "ov-hum": { chart: makeChart("ov-hum", COLOR.info), key: "humidity", limit: "humidity", n: OVERVIEW_POINTS },
      "ov-gas": { chart: makeChart("ov-gas", COLOR.warn), key: "gas_level", limit: "gas", n: OVERVIEW_POINTS },
      "an-temp": { chart: makeChart("an-temp", COLOR.teal), key: "temperature", limit: "temperature", n: MAX_POINTS },
      "an-hum": { chart: makeChart("an-hum", COLOR.info), key: "humidity", limit: "humidity", n: MAX_POINTS },
      "an-gas": { chart: makeChart("an-gas", COLOR.warn), key: "gas_level", limit: "gas", n: MAX_POINTS },
    };
  }

  function refreshCharts() {
    Object.entries(state.charts).forEach(([id, c]) => {
      const rows = state.history.slice(-c.n);
      c.chart.data.labels = rows.map((r) => clock(r.timestamp));
      c.chart.data.datasets[0].data = rows.map((r) => r[c.key]);
      c.chart.data.datasets[1].data = rows.map(() => state.limits[c.limit]);
      c.chart.update("none");
    });
  }

  // ---------- analytics tables ----------
  function renderStats() {
    const h = state.history;
    if (!h.length) return;
    const avg = (k) => h.reduce((s, r) => s + r[k], 0) / h.length;
    const stat = (label, value) => `<div class="stat"><small>${label}</small><b>${value}</b></div>`;
    $("#stats").innerHTML =
      stat("Average temperature", avg("temperature").toFixed(1) + " °C") +
      stat("Average humidity", avg("humidity").toFixed(1) + "%") +
      stat("Peak gas reading", Math.max(...h.map((r) => r.gas_level))) +
      stat("Readings stored", h.length);

    $("#records").innerHTML = h
      .slice(-50)
      .reverse()
      .map(
        (r) => `<tr><td>${stamp(r.timestamp)}</td><td>${r.temperature.toFixed(1)}</td><td>${r.humidity.toFixed(1)}</td><td>${r.gas_level}</td><td>${r.battery}</td><td>${esc(title(r.robot_status))}</td><td>${esc(r.source)}</td></tr>`
      )
      .join("");
  }

  async function loadAlerts() {
    const res = await fetch("/api/alerts?limit=200", { cache: "no-store" });
    if (res.status === 401) return (location.href = "/login");
    const d = await res.json();
    $("#alert-stats").innerHTML =
      `<div class="stat"><small>Active alerts</small><b style="color:${d.counts.active ? COLOR.danger : "#fff"}">${d.counts.active}</b></div>` +
      `<div class="stat"><small>Resolved alerts</small><b style="color:${COLOR.ok}">${d.counts.resolved}</b></div>`;
    $("#alert-rows").innerHTML = d.items.length
      ? d.items
          .map(
            (a) => `<tr><td>${esc(title(a.alert_type))}</td><td>${esc(a.reading)}</td>
              <td><span class="chip ${a.status === "ACTIVE" ? "danger" : "ok"}"><i class="dot"></i>${title(a.status)}</span></td>
              <td>${stamp(a.created_at)}</td><td>${a.resolved_at ? stamp(a.resolved_at) : "-"}</td></tr>`
          )
          .join("")
      : `<tr><td colspan="5" class="empty">No alerts recorded yet.</td></tr>`;
  }

  // ---------- routing ----------
  function route() {
    const key = (location.hash || "#overview").slice(1);
    state.page = PAGES[key] ? key : "overview";
    $$(".page").forEach((p) => p.classList.toggle("active", p.id === "page-" + state.page));
    $$(".side-nav a").forEach((a) => {
      if (a.dataset.page === state.page) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    $("#page-title").textContent = PAGES[state.page];
    document.title = PAGES[state.page] + " | DQ-LG1 LabGuard";
    if (state.page === "alerts") loadAlerts();
    if (state.page === "analytics") renderStats();
    Object.values(state.charts).forEach((c) => c.chart.resize());
    window.scrollTo(0, 0);
  }

  // ---------- data flow ----------
  function apply(snap) {
    if (!snap || !snap.reading) return;
    state.limits = snap.limits || state.limits;
    const r = snap.reading;
    const last = state.history[state.history.length - 1];
    if (!last || last.id !== r.id) {
      state.history.push(r);
      if (state.history.length > MAX_POINTS) state.history.shift();
    }
    renderKpis(r);
    renderNav(r, snap);
    renderAlerts(snap.alerts);
    renderStatus(snap);
    refreshCharts();
    if (state.page === "analytics") renderStats();

    const sig = JSON.stringify(snap.counts) + snap.alerts.map((a) => a.type).join("|");
    if (sig !== state.alertSig) {
      state.alertSig = sig;
      if (state.page === "alerts") loadAlerts();
    }
  }

  function connect() {
    setPill("#conn-pill", "Connecting", "warn");
    const es = new EventSource("/api/stream");
    es.onopen = () => setPill("#conn-pill", "Live", "ok");
    es.onmessage = (e) => {
      setPill("#conn-pill", "Live", "ok");
      apply(JSON.parse(e.data));
    };
    es.onerror = async () => {
      setPill("#conn-pill", "Reconnecting", "warn");
      // A 401 means the session expired: go back to the login page.
      try {
        const res = await fetch("/api/snapshot", { cache: "no-store" });
        if (res.status === 401) location.href = "/login";
      } catch (_) { /* offline: EventSource retries on its own */ }
    };
  }

  async function start() {
    buildKpis();
    buildCharts();
    try {
      const [h, s] = await Promise.all([
        fetch("/api/history?limit=" + MAX_POINTS, { cache: "no-store" }),
        fetch("/api/snapshot", { cache: "no-store" }),
      ]);
      if (h.status === 401 || s.status === 401) return (location.href = "/login");
      state.history = await h.json();
      apply(await s.json());
    } catch (e) {
      setPill("#conn-pill", "Offline", "danger");
    }
    route();
    window.addEventListener("hashchange", route);
    connect();
  }

  start();
})();
