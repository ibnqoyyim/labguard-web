import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const landingScript = readFileSync(
  new URL("../static/js/landing.js", import.meta.url),
  "utf8",
);

class Element {
  constructor(dataset = {}) {
    this.dataset = dataset;
    this.attributes = new Map();
    this.listeners = new Map();
    this.hidden = false;
    this.textContent = "";
    this.innerHTML = "";
    this.className = "";
    this.span = { textContent: "" };
  }

  addEventListener(type, callback) {
    this.listeners.set(type, callback);
  }

  querySelector(selector) {
    if (selector === "span") return this.span;
    throw new Error("Unexpected element selector: " + selector);
  }

  querySelectorAll() {
    return [];
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
}

function makeLandingPreview(apiResponses = {}) {
  const modes = ["overview", "analytics", "alerts", "camera"];
  const buttons = modes.map((mode) => new Element({ previewMode: mode }));
  buttons[0].setAttribute("aria-pressed", "true");
  buttons.slice(1).forEach((button) => {
    button.setAttribute("aria-pressed", "false");
  });
  const rail = new Element();
  rail.querySelectorAll = () => buttons;
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  [
    "live-mode",
    "preview-status",
    "preview-title",
    "preview-metrics",
    "preview-details",
    "live-foot",
    "preview-foot",
    "live-temp",
    "live-hum",
    "live-gas",
    "preview-temp",
    "preview-hum",
    "preview-gas",
  ].forEach(getNode);
  const document = {
    hidden: false,
    documentElement: { classList: { add() {}, remove() {} } },
    querySelector(selector) {
      if (selector === ".preview-rail") return rail;
      return null;
    },
    getElementById: getNode,
    addEventListener() {},
  };
  const location = { href: "http://localhost/" };
  const requests = [];

  vm.runInNewContext(
    landingScript,
    {
      AbortController,
      Date,
      document,
      fetch: async (url, options) => {
        requests.push({ url, options });
        if (url === "/api/public/snapshot") {
          return {
            ok: true,
            status: 200,
            json: async () => ({ available: false, mode: "Disconnected" }),
          };
        }
        return apiResponses[url] || { ok: false, status: 404 };
      },
      location,
      Number,
      setTimeout: () => 1,
      clearTimeout() {},
      console,
      window: { matchMedia: () => ({ matches: true }) },
    },
    { filename: "landing.js" },
  );
  return { buttons, location, nodes, requests };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test("dashboard preview loads records in place and keeps protected data guarded", async () => {
  const responses = {
    "/api/history?limit=8": {
      ok: true,
      status: 200,
      json: async () => [
        {
          timestamp: "2026-12-07T12:00:00Z",
          source: "simulation",
          temperature: 25.5,
          humidity: 50,
          gas_level: 110,
        },
      ],
    },
    "/api/alerts?limit=8": {
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          {
            alert_type: "<img src=x onerror=alert(1)>",
            status: "ACTIVE",
            reading: "32 °C",
            created_at: "2026-12-07T12:00:00Z",
          },
        ],
      }),
    },
  };
  const { buttons, location, nodes, requests } = makeLandingPreview(responses);
  const initialUrl = location.href;
  const clickMode = async (mode) => {
    buttons.find((button) => button.dataset.previewMode === mode).listeners
      .get("click")();
    await settle();
  };

  await clickMode("analytics");
  assert.equal(nodes.get("preview-title").textContent, "Recorded sensor data");
  assert.equal(nodes.get("preview-metrics").hidden, false);
  assert.match(nodes.get("preview-details").innerHTML, /preview-reading/);
  assert.match(nodes.get("preview-details").innerHTML, /Simulation/);
  assert.match(nodes.get("preview-details").innerHTML, /25\.5 °C/);
  assert.equal(buttons[1].attributes.get("aria-pressed"), "true");

  await clickMode("alerts");
  assert.equal(nodes.get("preview-title").textContent, "Alert history");
  assert.equal(nodes.get("preview-metrics").hidden, true);
  assert.match(nodes.get("preview-details").innerHTML, /&lt;img/);
  assert.doesNotMatch(nodes.get("preview-details").innerHTML, /<img/);
  assert.equal(buttons[2].attributes.get("aria-pressed"), "true");

  await clickMode("camera");
  assert.match(nodes.get("preview-details").innerHTML, /not been integrated/);
  assert.equal(location.href, initialUrl);
  assert.deepEqual(
    requests.map((request) => request.url),
    [
      "/api/public/snapshot",
      "/api/history?limit=8",
      "/api/alerts?limit=8",
    ],
  );
});

test("dashboard preview reports login requirement without navigating", async () => {
  const { buttons, location, nodes } = makeLandingPreview({
    "/api/alerts?limit=8": { ok: false, status: 401 },
  });
  buttons[2].listeners.get("click")();
  await settle();

  assert.match(nodes.get("preview-details").innerHTML, /Sign-in required/);
  assert.match(nodes.get("preview-details").innerHTML, /remain on the homepage/);
  assert.equal(location.href, "http://localhost/");
});
