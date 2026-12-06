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
