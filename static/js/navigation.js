(() => {
  const homepageToggle = document.querySelector(".menu-toggle");
  const homepageNav = document.querySelector(".nav");

  if (homepageToggle && homepageNav) {
    const closeHomepageMenu = () => {
      homepageNav.classList.remove("menu-open");
      homepageToggle.setAttribute("aria-expanded", "false");
      homepageToggle.setAttribute("aria-label", "Open navigation menu");
      homepageNav.querySelectorAll(".nav-group").forEach((group) => {
        group.open = false;
      });
    };

    homepageToggle.addEventListener("click", () => {
      const isOpen = homepageNav.classList.toggle("menu-open");
      homepageToggle.setAttribute("aria-expanded", String(isOpen));
      homepageToggle.setAttribute(
        "aria-label",
        isOpen ? "Close navigation menu" : "Open navigation menu",
      );
    });

    homepageNav.querySelectorAll(".nav-links a").forEach((link) => {
      link.addEventListener("click", closeHomepageMenu);
    });

    document.addEventListener("click", (event) => {
      if (!homepageNav.contains(event.target)) closeHomepageMenu();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeHomepageMenu();
    });
    window.addEventListener("scroll", closeHomepageMenu, { passive: true });
  }

  const dashboardToggle = document.querySelector(".mobile-nav-toggle");
  const sidebar = document.querySelector(".sidebar");
  if (dashboardToggle && sidebar) {
    const closeDashboardMenu = () => {
      sidebar.classList.remove("nav-open");
      dashboardToggle.setAttribute("aria-expanded", "false");
      dashboardToggle.setAttribute(
        "aria-label",
        "Open dashboard navigation",
      );
    };

    dashboardToggle.addEventListener("click", () => {
      const isOpen = sidebar.classList.toggle("nav-open");
      dashboardToggle.setAttribute("aria-expanded", String(isOpen));
      dashboardToggle.setAttribute(
        "aria-label",
        isOpen ? "Close dashboard navigation" : "Open dashboard navigation",
      );
    });

    sidebar.querySelectorAll(".side-nav a").forEach((link) => {
      link.addEventListener("click", closeDashboardMenu);
    });
  }
})();
