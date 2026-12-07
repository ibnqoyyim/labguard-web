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
  const themeColor = (name, fallback) => {
    if (typeof getComputedStyle !== "function") return fallback;
    return (
      getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim() || fallback
    );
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
    alertLoading: false,
    alertReload: false,
    stream: null,
    streamTimer: null,
    lastAuthCheck: 0,
    currentSource: null,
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
  const clock = (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? "Unknown time"
      : new Intl.DateTimeFormat(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }).format(date);
  };
  const stamp = (iso) => {
    if (!iso) return "Not recorded";
    const date = new Date(iso);
    return Number.isNaN(date.getTime())
      ? "Unknown time"
      : new Intl.DateTimeFormat(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }).format(date);
  };
  const title = (s) => {
    const value = String(s || "Unknown");
    return value.charAt(0) + value.slice(1).toLowerCase();
  };
  const sourceName = (source) =>
    ({ hardware: "Hardware", simulation: "Simulation", imported: "Imported" })[
      source
    ] || "Unknown source";
  const hasValue = (value) =>
    value !== null && value !== undefined && Number.isFinite(Number(value));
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
    if (!hasValue(v)) return ["info", "Unavailable"];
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
      unit: "raw",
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

  function renderKpis(r, snap) {
    KPIS.forEach((k) => {
      const v = r[k.field];
      const available = hasValue(v);
      const stale =
        r.source === "imported" ||
        (r.source === "hardware" && !snap.hardware_online);
      const [lvl, badge] = stale
        ? ["warn", r.source === "imported" ? "Imported" : "Stale"]
        : level(k.id, v);
      const el = $("#kpi-" + k.id);
      el.style.setProperty("--accent", COLOR[lvl]);
      $(".kpi-badge", el).textContent = badge;
      $(".v", el).textContent = available ? k.fmt(v) : "--";
      $(".gauge i", el).style.width =
        available && !stale
          ? Math.max(2, Math.min(100, k.gauge(v))) + "%"
          : "0%";
      $(".kpi-foot", el).textContent = available
        ? `${sourceName(r.source)} · Updated ${stamp(r.timestamp)} · ${k.foot()}`
        : "Unavailable in this reading";
    });
  }

  // ---------- panels ----------
  const row = (label, text, cls) =>
    `<div class="row"><span class="row-label">${label}</span><span class="chip ${cls}"><i class="dot"></i>${esc(text)}</span></div>`;

  function renderNav(r, snap) {
    const source = r.source || "unknown";
    const hardware = source === "hardware";
    const obstacleKnown = hardware && Number(r.obstacle) >= 0;
    $("#nav-panel").innerHTML =
      row(
        "Connection",
        hardware
          ? snap.hardware_online
            ? "Online"
            : "Offline · stale telemetry"
          : source === "simulation"
            ? "Simulation only"
            : "Unavailable",
        hardware && snap.hardware_online ? "ok" : hardware ? "danger" : "info",
      ) +
      row("Operating mode", snap.mode || "Unknown", "info") +
      row(
        "Last communication",
        hardware && r.timestamp
          ? stamp(r.timestamp)
          : "No current hardware communication",
        hardware && snap.hardware_online ? "ok" : "warn",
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
      row(
        "Battery condition",
        hasValue(r.battery)
          ? `${r.battery}% · ${sourceName(source)}`
          : "Not reported",
        hasValue(r.battery) ? "info" : "warn",
      ) +
      row("Navigation state", "Not reported by this device", "warn") +
      row("Reported robot status", title(r.robot_status), "info") +
      row("Data source", sourceName(source), hardware ? "ok" : "info");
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
            : snap.reading
              ? ["All clear", "No active alerts"]
              : [
                  "Waiting for readings",
                  "No current reading is available to evaluate",
                ];
      const tone = state[0] === "All clear" ? "ok" : "warn";
      box.innerHTML = `<div class="alert ${tone}"><i class="dot"></i><div><b>${state[0]}</b><span>${state[1]}</span></div></div>`;
      return;
    }
    box.innerHTML = alerts
      .map((a) => {
        const provenance = snap.reading?.source
          ? ` · ${sourceName(snap.reading.source)}`
          : "";
        return `<div class="alert ${a.severity}"><i class="dot"></i><div><b>${esc(title(a.type))}</b><span>${esc(a.reading)}${provenance} · Observed ${esc(stamp(snap.reading?.timestamp))}</span><span class="alert-desc">${esc(alertDescription(a.type))}</span></div></div>`;
      })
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

  function makeChart(id, color, unit) {
    const canvas = $("#" + id);
    const muted = themeColor("--chart-muted", COLOR.muted);
    const grid = themeColor("--chart-grid", "rgba(34, 54, 92, 0.7)");
    const tooltip = themeColor("--chart-tooltip", "#15264a");
    return new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Hardware",
            data: [],
            borderColor: color,
            backgroundColor: rgba(color, 0.18),
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: 0,
            pointHoverRadius: 5,
            spanGaps: false,
            fill: "origin",
          },
          {
            label: "Simulation",
            data: [],
            borderColor: COLOR.muted,
            backgroundColor: rgba(color, 0.2),
            borderDash: [5, 4],
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            spanGaps: false,
            fill: "origin",
          },
          {
            label: "Imported",
            data: [],
            borderColor: COLOR.teal,
            backgroundColor: rgba(color, 0.2),
            borderDash: [2, 3],
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            spanGaps: false,
            fill: "origin",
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
            padding: 20,
            labels: {
              color: muted,
              boxWidth: 10,
              boxHeight: 10,
              padding: 18,
              usePointStyle: true,
              pointStyle: "circle",
              font: { size: 11 },
            },
          },
          tooltip: {
            backgroundColor: tooltip,
            borderColor: COLOR.line,
            borderWidth: 1,
            titleColor: themeColor("--text", "#e6edf7"),
            bodyColor: themeColor("--soft", "#b8c6e0"),
            padding: 10,
            callbacks: {
              title(items) {
                return items.length ? clock(items[0].label) : "";
              },
              label(context) {
                const value = context.parsed.y;
                return `${context.dataset.label}: ${value}${unit ? ` ${unit}` : ""}`;
              },
            },
          },
        },
        layout: { padding: { top: 16 } },
        scales: {
          x: {
            grid: { display: false },
            border: { color: themeColor("--line", COLOR.line) },
            ticks: {
              color: muted,
              maxTicksLimit: 3,
              maxRotation: 0,
              callback(value) {
                const timestamp = this.getLabelForValue(value);
                const date = new Date(timestamp);
                if (Number.isNaN(date.getTime())) return "";
                const dates = this.chart.data.labels
                  .map((label) => new Date(label))
                  .filter((labelDate) => !Number.isNaN(labelDate.getTime()));
                const firstDate = dates[0];
                if (!firstDate) return "";
                const sameDay = dates.every(
                  (labelDate) =>
                    labelDate.getFullYear() === firstDate.getFullYear() &&
                    labelDate.getMonth() === firstDate.getMonth() &&
                    labelDate.getDate() === firstDate.getDate(),
                );
                const spansYears = dates.some(
                  (labelDate) =>
                    labelDate.getFullYear() !== firstDate.getFullYear(),
                );
                const format = sameDay
                  ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
                  : {
                      month: "short",
                      day: "numeric",
                      ...(spansYears ? { year: "2-digit" } : {}),
                    };
                return new Intl.DateTimeFormat(undefined, format).format(date);
              },
            },
          },
          y: {
            grid: { color: grid },
            border: { display: false },
            ticks: { color: muted },
            title: {
              display: true,
              text: unit || "Raw sensor reading",
              color: muted,
            },
          },
        },
      },
    });
  }

  function buildCharts() {
    Chart.defaults.font.family = '"Manrope", system-ui, sans-serif';
    state.charts = {
      "ov-temp": {
        chart: makeChart("ov-temp", COLOR.orange, "°C"),
        key: "temperature",
        limit: "temperature",
        unit: "°C",
        n: OVERVIEW_POINTS,
      },
      "ov-hum": {
        chart: makeChart("ov-hum", COLOR.sky, "%"),
        key: "humidity",
        limit: "humidity",
        unit: "%",
        n: OVERVIEW_POINTS,
      },
      "ov-gas": {
        chart: makeChart("ov-gas", COLOR.violet, "raw"),
        key: "gas_level",
        limit: "gas",
        unit: "raw",
        n: OVERVIEW_POINTS,
      },
      "an-temp": {
        chart: makeChart("an-temp", COLOR.orange, "°C"),
        key: "temperature",
        limit: "temperature",
        unit: "°C",
        n: MAX_POINTS,
      },
      "an-hum": {
        chart: makeChart("an-hum", COLOR.sky, "%"),
        key: "humidity",
        limit: "humidity",
        unit: "%",
        n: MAX_POINTS,
      },
      "an-gas": {
        chart: makeChart("an-gas", COLOR.violet, "raw"),
        key: "gas_level",
        limit: "gas",
        unit: "raw",
        n: MAX_POINTS,
      },
      "an-battery": {
        chart: makeChart("an-battery", COLOR.ok, "%"),
        key: "battery",
        limit: "battery",
        unit: "%",
        n: MAX_POINTS,
      },
    };
  }

  function updateChartTheme() {
    const muted = themeColor("--chart-muted", COLOR.muted);
    const grid = themeColor("--chart-grid", "rgba(34, 54, 92, 0.7)");
    const tooltip = themeColor("--chart-tooltip", "#15264a");
    const line = themeColor("--line", COLOR.line);
    const text = themeColor("--text", "#e6edf7");
    const soft = themeColor("--soft", "#b8c6e0");
    Object.values(state.charts).forEach(({ chart }) => {
      chart.options.plugins.legend.labels.color = muted;
      chart.options.plugins.tooltip.backgroundColor = tooltip;
      chart.options.plugins.tooltip.titleColor = text;
      chart.options.plugins.tooltip.bodyColor = soft;
      chart.options.scales.x.border.color = line;
      chart.options.scales.x.ticks.color = muted;
      chart.options.scales.y.grid.color = grid;
      chart.options.scales.y.ticks.color = muted;
      chart.options.scales.y.title.color = muted;
      chart.update("none");
    });
  }

  function refreshCharts() {
    Object.entries(state.charts).forEach(([id, c]) => {
      if (!c || !c.chart) return;
      const rows = state.history.slice(-c.n);
      c.chart.data.labels = rows.map((r) => r.timestamp);
      c.chart.data.datasets[0].data = rows.map((r) =>
        r.source === "hardware" && hasValue(r[c.key]) ? r[c.key] : null,
      );
      c.chart.data.datasets[1].data = rows.map((r) =>
        r.source === "simulation" && hasValue(r[c.key]) ? r[c.key] : null,
      );
      c.chart.data.datasets[2].data = rows.map((r) =>
        r.source === "imported" && hasValue(r[c.key]) ? r[c.key] : null,
      );
      c.chart.data.datasets[3].data = rows.map(() => state.limits[c.limit]);
      const card = $("#" + id).parentElement.parentElement;
      const summary = card && $(".chart-summary", card);
      if (summary) {
        const latest = rows
          .slice()
          .reverse()
          .find((reading) => hasValue(reading[c.key]));
        const value = latest && latest[c.key];
        const formattedValue =
          value === undefined
            ? "--"
            : c.limit === "temperature" || c.limit === "humidity"
              ? Number(value).toFixed(1)
              : String(value);
        $(".chart-value", summary).textContent =
          value === undefined
            ? formattedValue
            : `${formattedValue}${c.unit === "raw" ? " " : ""}${c.unit}`;
        const [statusClass, statusText] = latest
          ? level(c.limit, value)
          : ["info", "Unavailable"];
        const status = $(".chart-status", summary);
        status.textContent = statusText;
        status.className = `chart-status ${statusClass}`;
      }
      const box = $("#" + id).parentElement;
      if (box) {
        box.classList.toggle(
          "is-empty",
          !rows.some((reading) => hasValue(reading[c.key])),
        );
      }

      /* === chart intro motion: start === */
      let chart;
      let originalAnimation;
      let animationWasOverridden = false;
      try {
        chart = c.chart;
        const hasPlottedData = chart.data.datasets
          .slice(0, 3)
          .some((dataset) => dataset.data.some(hasValue));
        if (hasPlottedData && !c.introAnimated) {
          c.introAnimated = true;
          const reduceMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          if (!reduceMotion) {
            originalAnimation = chart.config.options.animation;
            chart.config.options.animation = {
              duration: 700,
              easing: "easeOutQuart",
              onComplete() {
                chart.config.options.animation = originalAnimation;
                animationWasOverridden = false;
              },
            };
            animationWasOverridden = true;
            chart.update();
            return;
          }
        }
      } catch (error) {
        if (animationWasOverridden && chart) {
          chart.config.options.animation = originalAnimation;
        }
        if (window.console && typeof window.console.warn === "function") {
          window.console.warn(
            "Chart intro animation was skipped; rendering instantly.",
            error,
          );
        }
      }
      /* === chart intro motion: end === */
      c.chart.update("none");
    });
  }

  // ---------- analytics tables ----------
  function renderStats() {
    const h = state.history;
    if (!h.length) {
      $("#stats").innerHTML =
        `<div class="stat"><small>Sensor history</small><b>No records</b></div>`;
      $("#records").innerHTML =
        `<tr><td colspan="7" class="empty">No sensor records are available yet.</td></tr>`;
      return;
    }
    const values = (key) =>
      h
        .filter((reading) => hasValue(reading[key]))
        .map((reading) => Number(reading[key]));
    const avg = (key) => {
      const samples = values(key);
      return samples.length
        ? samples.reduce((sum, value) => sum + value, 0) / samples.length
        : null;
    };
    const stat = (label, value, hue = "") =>
      `<div class="stat ${hue}"><small>${label}</small><b>${value}</b></div>`;
    $("#stats").innerHTML =
      stat(
        "Avg temperature, all sources",
        `${avg("temperature")?.toFixed(1) ?? "--"} °C · all sources`,
        "c-temp",
      ) +
      stat(
        "Avg humidity, all sources",
        `${avg("humidity")?.toFixed(1) ?? "--"}% · all sources`,
        "c-hum",
      ) +
      stat(
        "Peak gas, all sources",
        `${values("gas_level").length ? Math.max(...values("gas_level")) : "--"} · all sources`,
        "c-gas",
      ) +
      stat("Recent readings loaded", h.length);

    $("#records").innerHTML = h
      .slice(-50)
      .reverse()
      .map(
        (r) =>
          `<tr><td><time datetime="${esc(r.timestamp)}">${esc(stamp(r.timestamp))}</time></td><td>${hasValue(r.temperature) ? Number(r.temperature).toFixed(1) : "--"}</td><td>${hasValue(r.humidity) ? Number(r.humidity).toFixed(1) : "--"}</td><td>${hasValue(r.gas_level) ? r.gas_level : "--"}</td><td>${hasValue(r.battery) ? r.battery : "--"}</td><td>${esc(title(r.robot_status))}</td><td>${esc(sourceName(r.source))}</td></tr>`,
      )
      .join("");
  }

  async function loadAlerts() {
    if (state.alertLoading) {
      state.alertReload = true;
      return;
    }
    state.alertLoading = true;
    try {
      const res = await fetchWithTimeout("/api/alerts?limit=200");
      if (res.status === 401) return (location.href = "/login");
      if (!res.ok) throw new Error("Alert request failed");
      const d = await res.json();
      const activeItems = d.items.filter((item) => item.status === "ACTIVE");
      $("#alert-list").innerHTML = activeItems.length
        ? activeItems
            .map((alert) => {
              const severity = alertSeverity(alert.alert_type);
              const provenance = state.currentSource
                ? sourceName(state.currentSource)
                : "Source not recorded";
              return `<div class="alert ${severity}"><i class="dot"></i><div><b>${esc(title(alert.alert_type))}</b><span>${esc(alert.reading)} · ${esc(provenance)} · Raised ${esc(stamp(alert.created_at))}</span><span class="alert-desc">${esc(alertDescription(alert.alert_type))}</span></div></div>`;
            })
            .join("")
        : `<div class="alert ok"><i class="dot"></i><div><b>No active alerts</b><span>Historical alert conditions remain in the alert history.</span></div></div>`;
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
                <td><time datetime="${esc(a.created_at)}">${esc(stamp(a.created_at))}</time></td><td>${a.resolved_at ? `<time datetime="${esc(a.resolved_at)}">${esc(stamp(a.resolved_at))}</time>` : "-"}</td></tr>`;
            })
            .join("")
        : `<tr><td colspan="6" class="empty">No alerts recorded yet.</td></tr>`;
    } catch (error) {
      $("#alert-list").innerHTML =
        `<div class="alert warn"><i class="dot"></i><div><b>Alert status unavailable</b><span>Alert history could not be loaded. Reopen this page to retry.</span></div></div>`;
      if (state.page === "alerts") {
        setDataState(
          "Alert history could not be loaded. Check the connection and retry.",
          "error",
        );
      }
    } finally {
      state.alertLoading = false;
      if (state.alertReload) {
        state.alertReload = false;
        loadAlerts();
      }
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
      state.currentSource = null;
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
    state.currentSource = r.source || null;
    const alreadyLoaded =
      r.id !== undefined
        ? state.history.some((entry) => entry.id === r.id)
        : state.history[state.history.length - 1]?.timestamp === r.timestamp;
    if (!alreadyLoaded) {
      state.history.push(r);
      if (state.history.length > MAX_POINTS) state.history.shift();
    }
    renderKpis(r, snap);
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
      loadAlerts();
    }
  }

  async function fetchWithTimeout(url, timeoutMs = 8000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function checkSession() {
    const now = Date.now();
    if (now - state.lastAuthCheck < 10000) return;
    state.lastAuthCheck = now;
    try {
      const response = await fetchWithTimeout("/api/snapshot", 4000);
      if (response.status === 401) location.href = "/login";
    } catch (_) {
      // Network failures are handled by EventSource retry; they are not auth failures.
    }
  }

  function connect() {
    if (state.stream && state.stream.readyState !== 2) return;
    setPill("#conn-pill", "Connecting to server", "warn");
    const es = new EventSource("/api/stream");
    state.stream = es;
    let opened = false;
    const armTimeout = () => {
      clearTimeout(state.streamTimer);
      state.streamTimer = setTimeout(() => {
        if (!opened && es.readyState !== 1) {
          setPill("#conn-pill", "Connection timeout · retrying", "warn");
        }
      }, 10000);
    };
    armTimeout();
    es.onopen = () => {
      opened = true;
      clearTimeout(state.streamTimer);
      setPill("#conn-pill", "Stream connected", "ok");
    };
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
    es.onerror = () => {
      opened = false;
      setPill(
        "#conn-pill",
        navigator.onLine ? "Reconnecting" : "Browser offline",
        "warn",
      );
      armTimeout();
      checkSession();
      if (!navigator.onLine) {
        setDataState(
          "Browser network is offline. The stream will reconnect automatically when connectivity returns.",
          "error",
        );
      }
    };
  }

  async function start() {
    buildKpis();
    buildCharts();
    window.addEventListener("labguard-themechange", updateChartTheme);
    const [historyResult, snapshotResult] = await Promise.allSettled([
      fetchWithTimeout("/api/history?limit=" + MAX_POINTS).then((response) => {
        if (response.status === 401) {
          throw Object.assign(new Error("Unauthorized"), { status: 401 });
        }
        if (!response.ok) throw new Error("History request failed");
        return response.json();
      }),
      fetchWithTimeout("/api/snapshot").then((response) => {
        if (response.status === 401) {
          throw Object.assign(new Error("Unauthorized"), { status: 401 });
        }
        if (!response.ok) throw new Error("Snapshot request failed");
        return response.json();
      }),
    ]);
    const unauthorized = [historyResult, snapshotResult].some(
      (result) => result.status === "rejected" && result.reason.status === 401,
    );
    if (unauthorized) {
      location.href = "/login";
      return;
    }
    const historyError =
      historyResult.status !== "fulfilled" ||
      !Array.isArray(historyResult.value);
    state.history = historyError ? [] : historyResult.value;
    const snapshotLoaded = snapshotResult.status === "fulfilled";
    if (snapshotLoaded) apply(snapshotResult.value);
    refreshCharts();
    renderStats();
    route();
    window.addEventListener("hashchange", route);
    window.addEventListener("offline", () => {
      setPill("#conn-pill", "Browser offline", "warn");
      setDataState(
        "Browser network is offline. Waiting for connectivity to return.",
        "error",
      );
    });
    window.addEventListener("online", () => {
      setPill("#conn-pill", "Reconnecting", "warn");
      setDataState("Network restored. Reconnecting to live telemetry.");
      connect();
    });
    window.addEventListener("pagehide", () => {
      clearTimeout(state.streamTimer);
      state.stream?.close();
    });
    window.addEventListener("pageshow", connect);
    connect();
    loadAlerts();
    if (historyError) {
      setDataState(
        "Sensor history could not be loaded. Live readings may still arrive over the stream.",
        "error",
      );
    } else if (!snapshotLoaded) {
      setDataState(
        "Current status could not be loaded. Waiting for the live stream to recover.",
        "error",
      );
    }
  }

  start();
})();

// === motion: start ===
(() => {
  const pages = [];
  const animatedElements = [];
  let pageObserver;
  const reportMotionError = (error) => {
    try {
      if (window.console && typeof window.console.warn === "function") {
        window.console.warn("Dashboard motion enhancement was skipped.", error);
      }
    } catch (_) {}
  };

  const clearAnimations = () => {
    animatedElements.forEach((element) => {
      if (element) {
        element.classList.remove("motion-dashboard-enter");
        element.style.removeProperty("--dashboard-motion-delay");
      }
    });
  };

  try {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    if (typeof MutationObserver !== "function") return;

    const addPageMotion = (page) => {
      if (!page || !page.classList.contains("active")) return;
      page
        .querySelectorAll(".kpi, .panel, .chart-card, .stats, .cam")
        .forEach((element, index) => {
          if (!element || element.hidden) return;
          if (animatedElements.indexOf(element) === -1) {
            animatedElements.push(element);
            element.addEventListener("animationend", (event) => {
              try {
                if (
                  element &&
                  event &&
                  event.target === element &&
                  event.animationName === "dashboard-motion-enter"
                ) {
                  element.classList.remove("motion-dashboard-enter");
                  element.style.removeProperty("--dashboard-motion-delay");
                }
              } catch (error) {
                reportMotionError(error);
              }
            });
          }
          element.classList.remove("motion-dashboard-enter");
          element.style.setProperty(
            "--dashboard-motion-delay",
            `${Math.min(index, 6) * 45}ms`,
          );
          const beginAnimation = () => {
            try {
              if (
                page &&
                element &&
                page.classList.contains("active")
              ) {
                element.classList.add("motion-dashboard-enter");
              }
            } catch (error) {
              reportMotionError(error);
            }
          };
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(beginAnimation);
          } else {
            beginAnimation();
          }
        });
    };

    pageObserver = new MutationObserver((records) => {
      try {
        records.forEach((record) => {
          const page = record && record.target;
          if (page && page.classList.contains("active")) addPageMotion(page);
        });
      } catch (error) {
        clearAnimations();
        if (pageObserver) pageObserver.disconnect();
        reportMotionError(error);
      }
    });

    document.querySelectorAll(".page").forEach((page) => {
      if (!page) return;
      pages.push(page);
      pageObserver.observe(page, {
        attributes: true,
        attributeFilter: ["class"],
      });
    });
    pages.forEach(addPageMotion);
  } catch (error) {
    clearAnimations();
    if (pageObserver) pageObserver.disconnect();
    reportMotionError(error);
  }
})();
// === motion: end ===
