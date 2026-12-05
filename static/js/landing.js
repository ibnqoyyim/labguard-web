// Live readings strip on the landing page.
(function () {
  const $ = (id) => document.getElementById(id);
  const modePill = $("live-mode");
  const previewPill = $("preview-status");
  const REFRESH_MS = 15000;
  let refreshTimer;

  function setPill(pill, text, cls) {
    pill.className = "pill " + cls;
    pill.querySelector("span").textContent = text;
  }

  function setMode(text, cls) {
    setPill(modePill, text, cls);
    setPill(previewPill, text, cls);
  }

  function clearReadings() {
    [
      "live-temp",
      "live-hum",
      "live-gas",
      "preview-temp",
      "preview-hum",
      "preview-gas",
    ].forEach((id) => {
      $(id).textContent = "--";
    });
  }

  function setReadings(data) {
    const temperature = Number(data.temperature);
    const humidity = Number(data.humidity);
    const gas = Number(data.gas_level);
    $("live-temp").textContent = Number.isFinite(temperature)
      ? temperature.toFixed(1)
      : "--";
    $("live-hum").textContent = Number.isFinite(humidity)
      ? humidity.toFixed(1)
      : "--";
    $("live-gas").textContent = Number.isFinite(gas) ? String(gas) : "--";
    $("preview-temp").textContent = $("live-temp").textContent;
    $("preview-hum").textContent = $("live-hum").textContent;
    $("preview-gas").textContent = $("live-gas").textContent;
  }

  async function refresh() {
    if (document.hidden) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch("/api/public/snapshot", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("snapshot unavailable");
      const d = await res.json();
      if (d.protected) {
        setMode("Dashboard protected", "warn");
        clearReadings();
        $("live-foot").textContent =
          "Sign in through the dashboard to view current telemetry.";
        $("preview-foot").textContent =
          "Public snapshot is protected. Sign in through the dashboard for access.";
        return;
      }
      if (!d.available) {
        setMode(
          d.mode === "Disconnected" ? "Disconnected" : "No readings",
          "warn",
        );
        clearReadings();
        $("live-foot").textContent =
          "No sensor readings have been recorded yet.";
        $("preview-foot").textContent =
          "No public sensor snapshot is currently available.";
        return;
      }

      setReadings(d);
      const hardware = d.hardware_online === true && d.source === "hardware";
      const mode = hardware
        ? "Hardware online"
        : d.source === "imported"
          ? "Imported history"
          : d.source === "simulation"
            ? "Simulation data"
            : "Hardware offline";
      setMode(
        mode,
        hardware ? "ok" : d.source === "simulation" ? "info" : "warn",
      );
      const updated = d.timestamp
        ? new Date(d.timestamp).toLocaleString()
        : "time unavailable";
      const source =
        d.source === "hardware"
          ? hardware
            ? `Last hardware communication ${updated}.`
            : `Hardware is offline. Last received sample: ${updated}.`
          : d.source === "imported"
            ? `Imported historical sample from ${updated}; not a current device reading.`
            : d.source === "simulation"
              ? `Simulation data · sample updated ${updated}. No hardware device is connected.`
              : `Device status unavailable · sample updated ${updated}.`;
      $("live-foot").textContent = source;
      $("preview-foot").textContent =
        `${source} Public preview excludes battery, robot status and alert history.`;
    } catch (_) {
      setMode("Offline", "danger");
      clearReadings();
      $("live-foot").textContent =
        "The public telemetry endpoint is not reachable right now.";
      $("preview-foot").textContent =
        "Public telemetry is unavailable. The dashboard may also be unreachable.";
    } finally {
      clearTimeout(timeout);
    }
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (document.hidden) return;
    refreshTimer = setTimeout(async () => {
      await refresh();
      scheduleRefresh();
    }, REFRESH_MS);
  }

  document.addEventListener("visibilitychange", () => {
    clearTimeout(refreshTimer);
    if (!document.hidden) {
      refresh().then(scheduleRefresh);
    }
  });

  refresh().then(scheduleRefresh);
})();
