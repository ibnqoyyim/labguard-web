import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const dashboardScript = readFileSync(
  new URL("../static/js/dashboard.js", import.meta.url),
  "utf8",
);
const chartInstances = [];

class Element {
  constructor(id = "") {
    this.id = id;
    this.children = new Map();
    this.attributes = new Map();
    this.classes = new Set();
    this.classList = {
      add: (value) => this.classes.add(value),
      remove: (value) => this.classes.delete(value),
      contains: (value) => this.classes.has(value),
      toggle: (value, force) => {
        const enabled = force ?? !this.classes.has(value);
        if (enabled) this.classes.add(value);
        else this.classes.delete(value);
        return enabled;
      },
    };
    this.style = { setProperty() {} };
    this.hidden = false;
    this.textContent = "";
    this.innerHTML = "";
    this.className = "";
    this.parentElement = null;
  }

  querySelector(selector) {
    if (!this.children.has(selector)) {
      this.children.set(selector, new Element(selector));
    }
    return this.children.get(selector);
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  getContext() {
    return { canvas: this };
  }
}

class FakeChart {
  static defaults = { font: {} };

  constructor(context, config) {
    this.id = context.canvas.id;
    this.data = config.data;
    this.options = config.options;
    chartInstances.push(this);
  }

  update() {}
  resize() {}
}

function makeDashboard({
  history = [],
  snapshot,
  alerts,
  failures = [],
  unauthorized = [],
} = {}) {
  chartInstances.length = 0;
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) nodes.set(id, new Element(id));
    return nodes.get(id);
  };
  [
    "kpis",
    "nav-panel",
    "alert-list",
    "mode-pill",
    "hw-pill",
    "conn-pill",
    "side-mode",
    "side-hw",
    "last-update",
    "nav-badge",
    "stats",
    "records",
    "alert-stats",
    "alert-rows",
    "page-title",
    "data-state",
  ].forEach(getNode);
  ["temperature", "humidity", "gas", "battery"].forEach((metric) => {
    const node = getNode("kpi-" + metric);
    [".kpi-badge", ".v", ".gauge i", ".kpi-foot"].forEach((selector) =>
      node.querySelector(selector),
    );
  });
  [
    "ov-temp",
    "ov-hum",
    "ov-gas",
    "an-temp",
    "an-hum",
    "an-gas",
    "an-battery",
  ].forEach((id) => {
    const canvas = getNode(id);
    const box = new Element(id + "-box");
    const card = new Element(id + "-card");
    const summary = card.querySelector(".chart-summary");
    [".chart-value", ".chart-status"].forEach((selector) =>
      summary.querySelector(selector),
    );
    box.parentElement = card;
    canvas.parentElement = box;
  });

  const pages = ["overview", "analytics", "alerts", "camera"].map((page) => {
    const element = new Element("page-" + page);
    element.id = "page-" + page;
    return element;
  });
  const nav = ["overview", "analytics", "alerts", "camera"].map((page) => {
    const element = new Element("nav-" + page);
    element.dataset = { page };
    return element;
  });
  const document = {
    title: "",
    querySelector(selector) {
      if (selector.startsWith("#")) return getNode(selector.slice(1));
      throw new Error("Unexpected document selector: " + selector);
    },
    querySelectorAll(selector) {
      if (selector === ".page") return pages;
      if (selector === ".side-nav a") return nav;
      throw new Error("Unexpected document selector: " + selector);
    },
  };
  const streams = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      streams.push(this);
    }
    close() {
      this.readyState = 2;
    }
  }
  const defaultSnapshot = snapshot ?? {
    reading: null,
    alerts: [],
    counts: { active: 0, resolved: 0 },
    limits: { temperature: 32, humidity: 70, gas: 450, battery: 20 },
    mode: "Disconnected",
    hardware_online: false,
  };
  const fetch = async (url) => {
    if (failures.includes(url)) throw new Error("Request failed");
    const status = unauthorized.includes(url) ? 401 : 200;
    let body;
    if (url.startsWith("/api/history")) body = history;
    else if (url === "/api/snapshot") body = defaultSnapshot;
    else if (url.startsWith("/api/alerts")) {
      body = alerts ?? { counts: { active: 0, resolved: 0 }, items: [] };
    } else throw new Error("Unexpected API request: " + url);
    return {
      status,
      ok: status < 400,
      json: async () => body,
    };
  };
  const windowListeners = new Map();
  const window = {
    addEventListener(type, callback) {
      windowListeners.set(type, callback);
    },
    scrollTo() {},
  };
  const location = { hash: "", href: "" };
  const sandbox = {
    document,
    window,
    location,
    navigator: { onLine: true },
    fetch,
    Chart: FakeChart,
    EventSource: FakeEventSource,
    AbortController,
    Intl,
    Date,
    Number,
    JSON,
    Math,
    String,
    Object,
    Array,
    setTimeout: () => 1,
    clearTimeout() {},
  };
  vm.runInNewContext(dashboardScript, sandbox, { filename: "dashboard.js" });
  return { nodes, streams, location, windowListeners, charts: chartInstances };
}

async function settleStartup() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

const reading = (id, source, values = {}) => ({
  id,
  timestamp: "2026-12-05T12:00:00+00:00",
  temperature: 25,
  humidity: 50,
  gas_level: 120,
  battery: 80,
  robot_status: source === "simulation" ? "SIMULATED" : "UNKNOWN",
  obstacle: source === "hardware" ? 0 : -1,
  source,
  ...values,
});

test("renders current telemetry and keeps chart sources separate", async () => {
  const current = reading(3, "hardware");
  const dashboard = makeDashboard({
    history: [
      reading(1, "hardware"),
      reading(2, "simulation", { temperature: 28 }),
      reading(3, "imported", { temperature: 30 }),
    ],
    snapshot: {
      reading: current,
      alerts: [],
      counts: { active: 0, resolved: 1 },
      limits: { temperature: 32, humidity: 70, gas: 450, battery: 20 },
      mode: "Live hardware",
      hardware_online: true,
    },
  });
  await settleStartup();

  assert.equal(
    dashboard.nodes.get("kpi-temperature").querySelector(".v").textContent,
    "25.0",
  );
  assert.match(
    dashboard.nodes.get("kpi-temperature").querySelector(".kpi-foot")
      .textContent,
    /Hardware · Updated/,
  );
  assert.match(dashboard.nodes.get("nav-panel").innerHTML, /Online/);
  assert.match(dashboard.nodes.get("records").innerHTML, /Simulation/);
  assert.match(dashboard.nodes.get("records").innerHTML, /Imported/);
  const temperatureChart = dashboard.charts.find(
    (chart) => chart.id === "an-temp",
  );
  assert.deepEqual(temperatureChart.data.datasets[0].data, [25, null, null]);
  assert.deepEqual(temperatureChart.data.datasets[1].data, [null, 28, null]);
  assert.deepEqual(temperatureChart.data.datasets[2].data, [null, null, 30]);
  const temperatureSummary = dashboard.nodes
    .get("an-temp")
    .parentElement.parentElement.querySelector(".chart-summary");
  assert.equal(
    temperatureSummary.querySelector(".chart-value").textContent,
    "30.0°C",
  );
  assert.equal(
    temperatureSummary.querySelector(".chart-status").textContent,
    "Warm",
  );
  assert.equal(dashboard.streams.length, 1);
  assert.equal(dashboard.streams[0].url, "/api/stream");
});

test("empty history renders a clear state and empty chart markers", async () => {
  const dashboard = makeDashboard({ history: [] });
  await settleStartup();

  assert.match(dashboard.nodes.get("records").innerHTML, /No sensor records/);
  assert.match(dashboard.nodes.get("stats").innerHTML, /No records/);
  assert.equal(
    dashboard.nodes
      .get("an-battery")
      .parentElement.classList.contains("is-empty"),
    true,
  );
  assert.equal(
    dashboard.nodes
      .get("an-battery")
      .parentElement.parentElement.querySelector(".chart-summary")
      .querySelector(".chart-status").textContent,
    "Unavailable",
  );
});

test("chart source legend uses spaced circular toggles", async () => {
  const dashboard = makeDashboard();
  await settleStartup();
  const temperatureChart = dashboard.charts.find(
    (chart) => chart.id === "ov-temp",
  );

  assert.equal(temperatureChart.options.plugins.legend.position, "top");
  assert.equal(
    temperatureChart.options.plugins.legend.labels.pointStyle,
    "circle",
  );
  assert.equal(
    temperatureChart.options.plugins.legend.labels.padding,
    18,
  );
  assert.equal(temperatureChart.options.plugins.legend.padding, 20);
  assert.equal(temperatureChart.options.layout.padding.top, 16);
  assert.equal(temperatureChart.options.scales.x.ticks.maxTicksLimit, 3);
  assert.equal(temperatureChart.data.datasets[0].fill, "origin");
  assert.equal(temperatureChart.data.datasets[1].fill, "origin");
  const tickLabel = temperatureChart.options.scales.x.ticks.callback;
  const timestamp = "2026-12-05T13:34:00+00:00";
  const sameDayTimestamp = "2026-12-05T13:35:00+00:00";
  const sameDayLabels = [timestamp, sameDayTimestamp];
  const timeLabel = tickLabel.call(
    {
      chart: { data: { labels: sameDayLabels } },
      getLabelForValue: () => sameDayLabels[0],
    },
    0,
  );
  const dateLabels = [
    "2026-12-05T13:34:00+00:00",
    "2026-12-06T13:35:00+00:00",
  ];
  const dateLabel = tickLabel.call(
    {
      chart: { data: { labels: dateLabels } },
      getLabelForValue: () => dateLabels[0],
    },
    0,
  );
  assert.doesNotMatch(timeLabel, /Dec/i);
  assert.match(dateLabel, /Dec/i);
  const tooltipTitle =
    temperatureChart.options.plugins.tooltip.callbacks.title([
      { label: timestamp },
    ]);
  const expectedTitle = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
  assert.equal(
    tooltipTitle,
    expectedTitle,
  );
});

test("history API failure does not block stream startup", async () => {
  const dashboard = makeDashboard({ failures: ["/api/history?limit=300"] });
  await settleStartup();

  assert.equal(dashboard.streams.length, 1);
  assert.match(
    dashboard.nodes.get("data-state").textContent,
    /history could not be loaded/i,
  );
});

test("snapshot API failure reports status unavailable and still starts stream", async () => {
  const dashboard = makeDashboard({ failures: ["/api/snapshot"] });
  await settleStartup();

  assert.equal(dashboard.streams.length, 1);
  assert.match(
    dashboard.nodes.get("data-state").textContent,
    /status could not be loaded/i,
  );
});

test("hardware stale and reconnect states update without a page reload", async () => {
  const stale = reading(1, "hardware");
  const dashboard = makeDashboard({
    history: [stale],
    snapshot: {
      reading: stale,
      alerts: [],
      counts: { active: 0, resolved: 0 },
      limits: { temperature: 32, humidity: 70, gas: 450, battery: 20 },
      mode: "Disconnected",
      hardware_online: false,
    },
  });
  await settleStartup();
  const stream = dashboard.streams[0];
  assert.equal(
    dashboard.nodes.get("hw-pill").querySelector("span").textContent,
    "Hardware offline",
  );
  assert.equal(
    dashboard.nodes.get("kpi-temperature").querySelector(".kpi-badge")
      .textContent,
    "Stale",
  );

  stream.readyState = 1;
  stream.onmessage({
    data: JSON.stringify({
      reading: stale,
      alerts: [],
      counts: { active: 0, resolved: 0 },
      limits: { temperature: 32, humidity: 70, gas: 450, battery: 20 },
      mode: "Live hardware",
      hardware_online: true,
    }),
  });
  assert.equal(
    dashboard.nodes.get("hw-pill").querySelector("span").textContent,
    "Hardware online",
  );
  assert.equal(
    dashboard.nodes.get("records").innerHTML.match(/<tr>/g).length,
    1,
  );
});

test("EventSource errors report retry state and reopen cleanly", async () => {
  const dashboard = makeDashboard();
  await settleStartup();
  const stream = dashboard.streams[0];
  stream.onerror();
  assert.equal(
    dashboard.nodes.get("conn-pill").querySelector("span").textContent,
    "Reconnecting",
  );
  stream.readyState = 1;
  stream.onopen();
  assert.equal(
    dashboard.nodes.get("conn-pill").querySelector("span").textContent,
    "Stream connected",
  );
});

test("active and resolved alerts retain status, reading and timestamps", async () => {
  const dashboard = makeDashboard({
    alerts: {
      counts: { active: 1, resolved: 1 },
      items: [
        {
          alert_type: "HIGH TEMPERATURE",
          reading: "35 °C",
          status: "ACTIVE",
          created_at: "2026-12-05T11:00:00+00:00",
          resolved_at: null,
        },
        {
          alert_type: "LOW BATTERY",
          reading: "10%",
          status: "RESOLVED",
          created_at: "2026-12-04T11:00:00+00:00",
          resolved_at: "2026-12-04T11:30:00+00:00",
        },
      ],
    },
  });
  await settleStartup();

  assert.match(dashboard.nodes.get("alert-list").innerHTML, /35 °C/);
  assert.match(dashboard.nodes.get("alert-rows").innerHTML, /Resolved/);
  assert.match(dashboard.nodes.get("alert-rows").innerHTML, /10%/);
  assert.match(dashboard.nodes.get("alert-rows").innerHTML, /datetime=/);
});

test("expired dashboard API session redirects to login", async () => {
  const dashboard = makeDashboard({
    unauthorized: ["/api/history?limit=300"],
  });
  await settleStartup();
  assert.equal(dashboard.location.href, "/login");
  assert.equal(dashboard.streams.length, 0);
});
