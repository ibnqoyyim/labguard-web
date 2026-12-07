// Live readings strip on the landing page.
(function () {
  const $ = (id) => document.getElementById(id);
  const modePill = $("live-mode");
  const previewPill = $("preview-status");
  const REFRESH_MS = 15000;
  let refreshTimer;

  function initializeDashboardPreview() {
    const rail = document.querySelector(".preview-rail");
    const title = $("preview-title");
    const metrics = $("preview-metrics");
    const details = $("preview-details");
    if (!rail || !title || !metrics || !details) return;

    const modes = {
      overview: {
        title: "Monitoring overview",
        showMetrics: true,
        content:
          '<div class="preview-modules"><div><h4>Sensor analytics</h4><p>Review the latest public temperature, humidity and gas readings above.</p></div><div><h4>Alert management</h4><p>Alert history is not included in this public preview.</p></div></div>',
      },
      analytics: {
        title: "Recorded sensor data",
        showMetrics: true,
        content:
          '<div class="preview-message" role="status"><h4>Loading recorded readings</h4><p>Retrieving recent sensor records.</p></div>',
        endpoint: "/api/history?limit=8",
      },
      alerts: {
        title: "Alert history",
        showMetrics: false,
        content:
          '<div class="preview-message" role="status"><h4>Loading alert records</h4><p>Retrieving recent alert history.</p></div>',
        endpoint: "/api/alerts?limit=8",
      },
      camera: {
        title: "Camera status",
        showMetrics: false,
        content:
          '<div class="preview-message"><h4>Camera stream unavailable</h4><p>A camera feed has not been integrated into this version of LabGuard.</p></div>',
      },
    };
    const buttons = [...rail.querySelectorAll("[data-preview-mode]")];
    let requestId = 0;

    const escapeHtml = (value) =>
      String(value ?? "").replace(
        /[&<>"']/g,
        (character) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[character],
      );
    const formatTimestamp = (value) => {
      if (!value) return "Unknown time";
      const date = new Date(value);
      return Number.isNaN(date.getTime())
        ? "Unknown time"
        : date.toLocaleString();
    };
    const formatValue = (value) => {
      if (
        value === null ||
        value === undefined ||
        !Number.isFinite(Number(value))
      ) {
        return "--";
      }
      return String(value);
    };
    const showMessage = (heading, message) => {
      details.innerHTML = `
        <div class="preview-message" role="status">
          <h4>${escapeHtml(heading)}</h4>
          <p>${escapeHtml(message)}</p>
        </div>`;
    };

    function renderHistory(records) {
      if (!Array.isArray(records)) {
        throw new Error("Sensor history response was not a list.");
      }
      if (records.length === 0) {
        showMessage("No sensor records", "No recorded sensor readings are available.");
        return;
      }
      const sourceNames = {
        hardware: "Hardware",
        simulation: "Simulation",
        imported: "Imported",
      };
      const rows = records
        .slice(-6)
        .reverse()
        .map((record) => {
          const source = sourceNames[record.source] || "Unknown source";
          return `
            <li class="preview-reading">
              <div class="preview-reading-head">
                <time datetime="${escapeHtml(record.timestamp || "")}">${escapeHtml(formatTimestamp(record.timestamp))}</time>
                <span>${source}</span>
              </div>
              <dl class="preview-reading-values">
                <div><dt>Temperature</dt><dd>${escapeHtml(formatValue(record.temperature))} °C</dd></div>
                <div><dt>Humidity</dt><dd>${escapeHtml(formatValue(record.humidity))}%</dd></div>
                <div><dt>Gas</dt><dd>${escapeHtml(formatValue(record.gas_level))}</dd></div>
              </dl>
            </li>`;
        })
        .join("");
      details.innerHTML = `
        <ul class="preview-records" aria-label="Recent recorded sensor readings">
          ${rows}
        </ul>`;
    }

    function renderAlerts(data) {
      if (!data || !Array.isArray(data.items)) {
        throw new Error("Alert history response did not contain an item list.");
      }
      if (data.items.length === 0) {
        showMessage("No alert records", "No active or resolved alerts have been recorded.");
        return;
      }
      const alerts = data.items
        .slice(0, 6)
        .map((alert) => {
          const status =
            alert.status === "ACTIVE"
              ? "Active"
              : alert.status === "RESOLVED"
                ? "Resolved"
                : "Unknown status";
          return `
            <li class="preview-alert">
              <div>
                <h4>${escapeHtml(alert.alert_type || "Recorded alert")}</h4>
                <span class="preview-alert-status">${status}</span>
              </div>
              <p>${escapeHtml(alert.reading || "Reading unavailable")} · ${escapeHtml(formatTimestamp(alert.created_at))}</p>
            </li>`;
        })
        .join("");
      details.innerHTML = `
        <ul class="preview-records" aria-label="Recent alert records">
          ${alerts}
        </ul>`;
    }

    async function loadRecords(mode, id) {
      const selected = modes[mode];
      try {
        const response = await fetch(selected.endpoint, { cache: "no-store" });
        if (id !== requestId) return;
        if (response.status === 401 || response.status === 403) {
          showMessage(
            "Sign-in required",
            "Sign in to the dashboard to view these records. You remain on the homepage.",
          );
          return;
        }
        if (!response.ok) {
          throw new Error(`Request failed with status ${response.status}.`);
        }
        const data = await response.json();
        if (id !== requestId) return;
        if (mode === "analytics") renderHistory(data);
        else renderAlerts(data);
      } catch (error) {
        if (id !== requestId) return;
        console.error(`Could not load ${mode} preview records.`, error);
        showMessage(
          "Records unavailable",
          "Could not load these records right now. Select this preview again to retry.",
        );
      }
    }

    function selectMode(mode) {
      const selected = modes[mode];
      if (!selected) return;
      const id = ++requestId;
      title.textContent = selected.title;
      metrics.hidden = !selected.showMetrics;
      details.innerHTML = selected.content;
      buttons.forEach((button) => {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.previewMode === mode),
        );
      });
      if (selected.endpoint) loadRecords(mode, id);
    }

    buttons.forEach((button) => {
      button.addEventListener("click", () =>
        selectMode(button.dataset.previewMode),
      );
    });
  }

  initializeDashboardPreview();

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

// === motion: start ===
(() => {
  const root = document.documentElement;
  const revealTargets = [];
  const heroTargets = [];
  let revealObserver;
  let statusObserver;
  const reportMotionError = (error) => {
    try {
      if (window.console && typeof window.console.warn === "function") {
        window.console.warn("Landing motion enhancement was skipped.", error);
      }
    } catch (_) {}
  };

  try {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const header = document.querySelector(".site-header");
    if (header) {
      const updateHeader = () => {
        try {
          if (header) {
            header.classList.toggle("motion-scrolled", window.scrollY > 8);
          }
        } catch (error) {
          reportMotionError(error);
        }
      };
      window.addEventListener("scroll", updateHeader, { passive: true });
      updateHeader();
    }

    const livePills = [
      document.getElementById("live-mode"),
      document.getElementById("preview-status"),
    ].filter((pill) => pill !== null);
    const syncLivePills = () => {
      try {
        livePills.forEach((pill) => {
          if (pill) {
            pill.classList.toggle("motion-live", pill.classList.contains("ok"));
          }
        });
      } catch (error) {
        reportMotionError(error);
      }
    };
    syncLivePills();
    if (typeof MutationObserver === "function" && livePills.length) {
      statusObserver = new MutationObserver(syncLivePills);
      livePills.forEach((pill) => {
        if (pill) {
          statusObserver.observe(pill, {
            attributes: true,
            attributeFilter: ["class"],
          });
        }
      });
    }

    const heroVisual = document.querySelector(".hero-visual");
    if (heroVisual && heroVisual.querySelector(".robot-frame")) {
      heroVisual.classList.add("motion-robot-ready");
    }

    if (typeof IntersectionObserver !== "function") return;

    const revealSelector =
      ".section-head, .watch-item, .step, .arch-node, .dashboard-preview, .road, .contract-list, .cta";
    document.querySelectorAll("main > section").forEach((section) => {
      if (!section) return;
      section.querySelectorAll(revealSelector).forEach((element, index) => {
        if (!element) return;
        revealTargets.push({
          element,
          delay: Math.min(index, 5) * 70,
        });
      });
    });

    const heroSelector =
      ".hero > div:first-child > .eyebrow, .hero > div:first-child > h1, .hero > div:first-child > .lead, .hero > div:first-child > .actions, .hero > div:first-child > .pills";
    document.querySelectorAll(heroSelector).forEach((element, index) => {
      if (element) {
        heroTargets.push({
          element,
          delay: index * 90,
        });
      }
    });

    const clearRevealClasses = () => {
      root.classList.remove("motion-landing-ready");
      revealTargets.forEach(({ element }) => {
        if (element) {
          element.classList.remove("motion-pending", "motion-in");
          element.style.removeProperty("--motion-delay");
        }
      });
      heroTargets.forEach(({ element }) => {
        if (element) {
          element.classList.remove("motion-hero");
          element.style.removeProperty("--motion-delay");
        }
      });
    };

    revealObserver = new IntersectionObserver(
      (entries) => {
        try {
          entries.forEach((entry) => {
            const element = entry && entry.target;
            if (!element || !entry.isIntersecting) return;
            element.classList.remove("motion-pending");
            element.classList.add("motion-in");
            revealObserver.unobserve(element);
          });
        } catch (error) {
          clearRevealClasses();
          if (revealObserver) revealObserver.disconnect();
          reportMotionError(error);
        }
      },
      { threshold: 0.14 },
    );

    revealTargets.forEach(({ element, delay }) => {
      if (!element) return;
      element.style.setProperty("--motion-delay", `${delay}ms`);
      element.classList.add("motion-pending");
      revealObserver.observe(element);
    });

    root.classList.add("motion-landing-ready");
    heroTargets.forEach(({ element, delay }) => {
      if (!element) return;
      element.style.setProperty("--motion-delay", `${delay}ms`);
      element.classList.add("motion-hero");
    });

    const clearCompletedAnimation = (event) => {
      try {
        const element = event && event.target;
        if (!element || event.animationName !== "landing-motion-reveal") return;
        element.classList.remove("motion-in", "motion-hero");
        element.style.removeProperty("--motion-delay");
      } catch (error) {
        reportMotionError(error);
      }
    };
    revealTargets.forEach(({ element }) => {
      if (element) element.addEventListener("animationend", clearCompletedAnimation);
    });
    heroTargets.forEach(({ element }) => {
      if (element) element.addEventListener("animationend", clearCompletedAnimation);
    });
  } catch (error) {
    root.classList.remove("motion-landing-ready");
    revealTargets.forEach(({ element }) => {
      if (element) {
        element.classList.remove("motion-pending", "motion-in");
        element.style.removeProperty("--motion-delay");
      }
    });
    heroTargets.forEach(({ element }) => {
      if (element) {
        element.classList.remove("motion-hero");
        element.style.removeProperty("--motion-delay");
      }
    });
    const heroVisual = document.querySelector(".hero-visual");
    if (heroVisual) heroVisual.classList.remove("motion-robot-ready");
    if (revealObserver) revealObserver.disconnect();
    if (statusObserver) statusObserver.disconnect();
    reportMotionError(error);
  }
})();
// === motion: end ===
