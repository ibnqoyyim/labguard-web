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
      const d = await res.json();
      if (!d.available) throw new Error("no data");

      $("live-temp").textContent = d.temperature.toFixed(1);
      $("live-hum").textContent = d.humidity.toFixed(1);
      $("live-gas").textContent = d.gas_level;
      $("live-foot").textContent =
        "Robot " + d.robot_status.toLowerCase() + ", battery " + d.battery + "%";
      setMode(d.mode, d.mode === "Live hardware" ? "ok" : "info");
    } catch (e) {
      setMode("Offline", "danger");
      $("live-foot").textContent = "The control centre is not reachable right now.";
    }
  }

  refresh();
  setInterval(refresh, 5000);
})();
