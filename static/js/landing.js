// Live readings strip on the landing page.
(function () {
  const $ = (id) => document.getElementById(id);
  const modePill = $("live-mode");

  function setMode(text, cls) {
    modePill.className = "pill " + cls;
    modePill.querySelector("span").textContent = text;
  }

  async function refresh() {
    try {
      const res = await fetch("/api/public/snapshot", { cache: "no-store" });
      if (!res.ok) throw new Error("snapshot unavailable");
      const d = await res.json();
      if (d.protected) {
        setMode("Dashboard protected", "warn");
        $("live-foot").textContent =
          "Sign in through the dashboard to view current telemetry.";
        return;
      }
      if (!d.available) {
        setMode(
          d.mode === "Disconnected" ? "Disconnected" : "No readings",
          "warn",
        );
        $("live-foot").textContent =
          "No sensor readings have been recorded yet.";
        return;
      }

      $("live-temp").textContent = d.temperature.toFixed(1);
      $("live-hum").textContent = d.humidity.toFixed(1);
      $("live-gas").textContent = d.gas_level;
      const hardware = d.hardware_online === true && d.source === "hardware";
      const mode = hardware
        ? "Hardware connected"
        : d.source === "imported"
          ? "Imported history"
          : d.source === "simulation"
            ? "Simulation data"
            : "Device disconnected";
      setMode(
        mode,
        hardware ? "ok" : d.source === "simulation" ? "info" : "warn",
      );
      $("live-foot").textContent = hardware
        ? `Hardware reading received ${new Date(d.timestamp).toLocaleString()}.`
        : d.source === "imported"
          ? "Showing historical imported data, not a current device reading."
          : d.source === "simulation"
            ? "Generated demo data. No hardware device is connected."
            : "No current hardware connection is available.";
    } catch (e) {
      setMode("Offline", "danger");
      $("live-foot").textContent =
        "The control centre is not reachable right now.";
    }
  }

  refresh();
  setInterval(refresh, 5000);
})();
