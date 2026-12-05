// DQ-LG1 control centre: live updates over Server-Sent Events.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const COLOR = {
    ok: "#34d399",
    warn: "#fbbf24",
    danger: "#f87171",
    info: "#3b82f6",
    teal: "#22b8cf",
    muted: "#8fa3c4",
    line: "#22365c",
    orange: "#fb923c",
    sky: "#38bdf8",
    violet: "#a78bfa",
    pink: "#f472b6",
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
    String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const clock = (iso) => iso.slice(11, 19);
  const stamp = (iso) => (iso ? iso.replace("T", " ") : "");
  const title = (s) => s.charAt(0) + s.slice(1).toLowerCase();
  const alertSeverity = (type) =>
    ["ELEVATED GAS READING", "LOW BATTERY"].includes(type) ? "danger" : "warn";
  const alertDescription = (type) =>
    ({
      "HIGH TEMPERATURE":
        "Temperature reached or exceeded its configured limit.",
      "HIGH HUMIDITY": "Humidity reached or exceeded its configured limit.",
      "ELEVATED GAS READING":
        "Gas reading reached or exceeded its configured limit.",
      "OBSTACLE DETECTED": "The device reported an obstacle.",
      "LOW BATTERY": "Battery reached or fell below its configured limit.",
    })[type] || "A configured alert condition was recorded.";

  // ---------- thresholds ----------
  function level(kind, v) {
    const L = state.limits;
    if (kind === "temperature")
      return v >= L.temperature
        ? ["danger", "High"]
        : v >= L.temperature - 2
          ? ["warn", "Warm"]
          : ["ok", "Normal"];
    if (kind === "humidity")
      return v >= L.humidity
        ? ["danger", "High"]
        : v >= L.humidity - 5
          ? ["warn", "Rising"]
          : ["ok", "Normal"];
    if (kind === "gas")
      return v >= L.gas
        ? ["danger", "Elevated"]
        : v >= L.gas - 100
          ? ["warn", "Watch"]
          : ["ok", "Normal"];
    return v <= L.battery
      ? ["danger", "Low"]
      : v <= L.battery + 20
        ? ["warn", "Draining"]
        : ["ok", "Good"];
  }

  const KPIS = [
    {
      id: "temperature",
      hue: "c-temp",
      label: "Temperature",
      field: "temperature",
      unit: "°C",
      fmt: (v) => v.toFixed(1),
      gauge: (v) => (v / 40) * 100,
      foot: () => `Alert at ${state.limits.temperature} °C`,
    },
    {
      id: "humidity",
      hue: "c-hum",
      label: "Humidity",
      field: "humidity",
      unit: "%",
      fmt: (v) => v.toFixed(1),
      gauge: (v) => v,
      foot: () => `Alert at ${state.limits.humidity}%`,
    },
    {
      id: "gas",
      hue: "c-gas",
      label: "Gas sensor",
      field: "gas_level",
      unit: "",
      fmt: (v) => String(v),
      gauge: (v) => (v / 600) * 100,
      foot: () => `Alert at ${state.limits.gas}`,
    },
    {
      id: "battery",
      hue: "c-batt",
      label: "Battery",
      field: "battery",
      unit: "%",
      fmt: (v) => String(v),
      gauge: (v) => v,
      foot: () => `Alert at ${state.limits.battery}%`,
    },
  ];

  function buildKpis() {
    $("#kpis").innerHTML = KPIS.map(
      (k) => `
      <div class="kpi ${k.hue}" id="kpi-${k.id}">
        <div class="kpi-top"><span class="kpi-label">${k.label}</span><span class="kpi-badge">--</span></div>
        <div class="kpi-value"><span class="v">--</span><span class="kpi-unit">${k.unit}</span></div>
        <div class="gauge"><i style="width:0%"></i></div>
        <div class="kpi-foot">--</div>
      </div>`,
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
      $(".gauge i", el).style.width =
        Math.max(2, Math.min(100, k.gauge(v))) + "%";
      $(".kpi-foot", el).textContent = k.foot();
    });
  }

  // ---------- panels ----------
  const row = (label, text, cls) =>
    `<div class="row"><span class="row-label">${label}</span><span class="chip ${cls}"><i class="dot"></i>${esc(text)}</span></div>`;

  function renderNav(r, snap) {
    const source = r.source || "unknown";
    const sourceLabel =
      {
        hardware: "Robot hardware",
        simulation: "Simulation",
        imported: "Imported legacy record",
      }[source] || "Unknown source";
    const isImported = source === "imported";
    const obstacleKnown = !isImported && r.obstacle >= 0;
    $("#nav-panel").innerHTML =
      row(
        "Robot state",
        isImported ? "Not present in legacy data" : title(r.robot_status),
        "info",
      ) +
      row(
        "Obstacle telemetry",
        !obstacleKnown
          ? "Not reported"
          : r.obstacle === 1
            ? "Obstacle reported"
            : "No obstacle reported",
        !obstacleKnown ? "info" : r.obstacle === 1 ? "warn" : "ok",
      ) +
      row("Movement control", "Not provided by this service", "warn") +
      row("Data source", sourceLabel, source === "hardware" ? "ok" : "info");
  }

  function renderAlerts(alerts, snap = {}) {
    const box = $("#alert-list");
    if (!alerts.length) {
      const state =
        snap.mode === "Imported history"
          ? [
              "Historical readings only",
              "Not evaluated as current alert conditions",
            ]
          : snap.mode === "Disconnected"
            ? [
                "Device disconnected",
                "No current reading is available to evaluate",
              ]
            : !snap.reading
              ? [
                  "Waiting for readings",
                  "No current reading is available to evaluate",
                ]
              : ["All clear", "No active alerts"];
      const tone = state[0] === "All clear" ? "ok" : "warn";
      box.innerHTML = `<div class="alert ${tone}"><i class="dot"></i><div><b>${state[0]}</b><span>${state[1]}</span></div></div>`;
      return;
    }
    box.innerHTML = alerts
      .map(
        (a) =>
          `<div class="alert ${a.severity}"><i class="dot"></i><div><b>${esc(title(a.type))}</b><span>${esc(a.reading)}</span></div></div>`,
      )
      .join("");
  }

  function setPill(id, text, cls) {
    const el = $(id);
    el.className = "pill " + cls;
    $("span", el).textContent = text;
  }

  function setDataState(message, kind = "empty") {
    const el = $("#data-state");
    if (!el) return;
    el.textContent = message;
    el.className = "state-message " + kind;
    el.hidden = !message;
  }

  function renderStatus(snap) {
    const live = snap.hardware_online;
    const mode = snap.mode || "Disconnected";
    const modeClass =
      mode === "Live hardware" ? "ok" : mode === "Simulation" ? "info" : "warn";
    setPill("#mode-pill", mode, modeClass);
    setPill(
      "#hw-pill",
      live ? "Hardware online" : "Hardware offline",
      live ? "ok" : "danger",
    );
    const m = $("#side-mode");
    m.textContent = mode;
    m.style.color = live
      ? "var(--ok)"
      : mode === "Simulation"
        ? "var(--blue)"
        : "var(--warn)";
    const h = $("#side-hw");
    h.textContent = live ? "Online" : "Offline";
    h.style.color = live ? "var(--ok)" : "var(--danger)";
    $("#last-update").textContent = snap.reading
      ? stamp(snap.reading.timestamp)
      : "No readings";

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
          {
            label: "Hardware",
            data: [],
            borderColor: color,
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5,
            spanGaps: false,
            fill: false,
          },
          {
            label: "Simulation",
            data: [],
            borderColor: COLOR.muted,
            borderDash: [5, 4],
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            spanGaps: false,
            fill: false,
          },
          {
            label: "Imported",
            data: [],
            borderColor: COLOR.teal,
            borderDash: [2, 3],
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            spanGaps: false,
            fill: false,
          },
          {
            label: "Alert limit",
            data: [],
            borderColor: COLOR.danger,
            borderDash: [5, 5],
            borderWidth: 1.2,
            pointRadius: 0,
            pointHoverRadius: 0,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 350 },
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            display: true,
            position: "top",
            labels: { color: COLOR.muted, boxWidth: 12, usePointStyle: true },
          },
          tooltip: {
            backgroundColor: "#15264a",
            borderColor: COLOR.line,
            borderWidth: 1,
            titleColor: "#e6edf7",
            bodyColor: "#b8c6e0",
            padding: 10,
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { color: COLOR.line },
            ticks: { color: COLOR.muted, maxTicksLimit: 6, maxRotation: 0 },
          },
          y: {
            grid: { color: "rgba(34, 54, 92, 0.7)" },
            border: { display: false },
            ticks: { color: COLOR.muted },
          },
        },
      },
    });
  }

  function buildCharts() {
    Chart.defaults.font.family = '"Manrope", system-ui, sans-serif';
    state.charts = {
      "ov-temp": {
        chart: makeChart("ov-temp", COLOR.orange),
        key: "temperature",
        limit: "temperature",
        n: OVERVIEW_POINTS,
      },
      "ov-hum": {
        chart: makeChart("ov-hum", COLOR.sky),
        key: "humidity",
        limit: "humidity",
        n: OVERVIEW_POINTS,
      },
      "ov-gas": {
        chart: makeChart("ov-gas", COLOR.violet),
        key: "gas_level",
        limit: "gas",
        n: OVERVIEW_POINTS,
      },
      "an-temp": {
        chart: makeChart("an-temp", COLOR.orange),
        key: "temperature",
        limit: "temperature",
        n: MAX_POINTS,
      },
      "an-hum": {
        chart: makeChart("an-hum", COLOR.sky),
        key: "humidity",
        limit: "humidity",
        n: MAX_POINTS,
      },
      "an-gas": {
        chart: makeChart("an-gas", COLOR.violet),
        key: "gas_level",
        limit: "gas",
        n: MAX_POINTS,
      },
    };
  }

  function refreshCharts() {
    Object.entries(state.charts).forEach(([id, c]) => {
      const rows = state.history.slice(-c.n);
      c.chart.data.labels = rows.map((r) => clock(r.timestamp));
      c.chart.data.datasets[0].data = rows.map((r) =>
        r.source === "hardware" ? r[c.key] : null,
      );
      c.chart.data.datasets[1].data = rows.map((r) =>
        r.source === "simulation" ? r[c.key] : null,
      );
      c.chart.data.datasets[2].data = rows.map((r) =>
        r.source === "imported" ? r[c.key] : null,
      );
      c.chart.data.datasets[3].data = rows.map(() => state.limits[c.limit]);
      c.chart.update("none");
    });
  }

  // ---------- analytics tables ----------
  function renderStats() {
    const h = state.history;
    if (!h.length) {
      $("#records").innerHTML =
        `<tr><td colspan="7" class="empty">No sensor records are available yet.</td></tr>`;
      return;
    }
    const avg = (k) => h.reduce((s, r) => s + r[k], 0) / h.length;
    const stat = (label, value, hue = "") =>
      `<div class="stat ${hue}"><small>${label}</small><b>${value}</b></div>`;
    $("#stats").innerHTML =
      stat(
        "Avg temperature, all sources",
        avg("temperature").toFixed(1) + " °C",
        "c-temp",
      ) +
      stat(
        "Avg humidity, all sources",
        avg("humidity").toFixed(1) + "%",
        "c-hum",
      ) +
      stat(
        "Peak gas, all sources",
        Math.max(...h.map((r) => r.gas_level)),
        "c-gas",
      ) +
      stat("Recent readings loaded", h.length);

    $("#records").innerHTML = h
      .slice(-50)
      .reverse()
      .map(
        (r) =>
          `<tr><td>${esc(stamp(r.timestamp))}</td><td>${r.temperature.toFixed(1)}</td><td>${r.humidity.toFixed(1)}</td><td>${r.gas_level}</td><td>${r.battery}</td><td>${esc(title(r.robot_status))}</td><td>${esc(r.source)}</td></tr>`,
      )
      .join("");
  }

  async function loadAlerts() {
    try {
      const res = await fetch("/api/alerts?limit=200", { cache: "no-store" });
      if (res.status === 401) return (location.href = "/login");
      if (!res.ok) throw new Error("Alert request failed");
      const d = await res.json();
      $("#alert-stats").innerHTML =
        `<div class="stat"><small>Active alerts</small><b style="color:${d.counts.active ? COLOR.danger : "#fff"}">${d.counts.active}</b></div>` +
        `<div class="stat"><small>Resolved alerts</small><b style="color:${COLOR.ok}">${d.counts.resolved}</b></div>`;
      $("#alert-rows").innerHTML = d.items.length
        ? d.items
            .map((a) => {
              const severity = alertSeverity(a.alert_type);
              return `<tr><td><b>${esc(title(a.alert_type))}</b><small class="alert-desc">${esc(alertDescription(a.alert_type))}</small></td><td>${esc(a.reading)}</td>
                <td><span class="chip ${severity}"><i class="dot"></i>${title(severity)}</span></td>
                <td><span class="chip ${a.status === "ACTIVE" ? "danger" : "ok"}"><i class="dot"></i>${esc(title(a.status))}</span></td>
                <td>${esc(stamp(a.created_at))}</td><td>${a.resolved_at ? esc(stamp(a.resolved_at)) : "-"}</td></tr>`;
            })
            .join("")
        : `<tr><td colspan="6" class="empty">No alerts recorded yet.</td></tr>`;
    } catch (error) {
      setDataState(
        "Alert history could not be loaded. Check the connection and retry.",
        "error",
      );
    }
  }

  // ---------- routing ----------
  function route() {
    const key = (location.hash || "#overview").slice(1);
    state.page = PAGES[key] ? key : "overview";
    $$(".page").forEach((p) =>
      p.classList.toggle("active", p.id === "page-" + state.page),
    );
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
    if (!snap || !snap.reading) {
      state.limits = snap?.limits || state.limits;
      renderStatus(snap || {});
      renderAlerts(snap?.alerts || [], snap || {});
      const message =
        snap?.mode === "Disconnected"
          ? "No readings yet. Hardware is disconnected and simulation is disabled."
          : "No sensor readings are available yet. Waiting for the first update.";
      setDataState(message);
      return;
    }
    setDataState("");
    state.limits = snap.limits || state.limits;
    const r = snap.reading;
    const last = state.history[state.history.length - 1];
    if (!last || last.id !== r.id) {
      state.history.push(r);
      if (state.history.length > MAX_POINTS) state.history.shift();
    }
    renderKpis(r);
    renderNav(r, snap);
    renderAlerts(snap.alerts || [], snap);
    renderStatus(snap);
    refreshCharts();
    if (state.page === "analytics") renderStats();

    const sig =
      JSON.stringify(snap.counts) +
      (snap.alerts || []).map((a) => a.type).join("|");
    if (sig !== state.alertSig) {
      state.alertSig = sig;
      if (state.page === "alerts") loadAlerts();
    }
  }

  function connect() {
    setPill("#conn-pill", "Connecting to server", "warn");
    const es = new EventSource("/api/stream");
    es.onopen = () => setPill("#conn-pill", "Stream connected", "ok");
    es.onmessage = (e) => {
      setPill("#conn-pill", "Stream connected", "ok");
      try {
        apply(JSON.parse(e.data));
      } catch (error) {
        setDataState(
          "The server sent unreadable telemetry. Waiting for the next update.",
          "error",
        );
      }
    };
    es.onerror = async () => {
      setPill("#conn-pill", "Reconnecting", "warn");
      // A 401 means the session expired: go back to the login page.
      try {
        const res = await fetch("/api/snapshot", { cache: "no-store" });
        if (res.status === 401) location.href = "/login";
      } catch (_) {
        setDataState(
          "The data stream is unavailable. Reconnecting to the server.",
          "error",
        );
      }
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
      if (h.status === 401 || s.status === 401)
        return (location.href = "/login");
      if (!h.ok || !s.ok) throw new Error("Dashboard data request failed");
      state.history = await h.json();
      apply(await s.json());
    } catch (e) {
      setPill("#conn-pill", "Connection error", "danger");
      setDataState(
        "Sensor data could not be loaded. Check the server and try again.",
        "error",
      );
    }
    route();
    window.addEventListener("hashchange", route);
    connect();
  }

  start();
})();
