(() => {
  const root = document.documentElement;
  const buttons = document.querySelectorAll(".theme-toggle");
  let theme = "dark";

  try {
    theme = localStorage.getItem("labguard-theme") === "light" ? "light" : "dark";
  } catch (error) {
    theme = "dark";
  }

  const applyTheme = () => {
    root.dataset.theme = theme;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) {
      themeColor.setAttribute("content", theme === "light" ? "#f4f7fb" : "#0a1222");
    }
    buttons.forEach((button) => {
      const nextTheme = theme === "dark" ? "light" : "dark";
      const label = nextTheme === "light" ? "Light" : "Dark";
      button.setAttribute("aria-label", `Switch to ${nextTheme} theme`);
      button.setAttribute("aria-pressed", String(theme === "light"));
      button.querySelector(".theme-label").textContent = label;
      button.querySelector(".theme-mark").textContent =
        nextTheme === "light" ? "☼" : "☾";
    });
    window.dispatchEvent(new CustomEvent("labguard-themechange", {
      detail: { theme },
    }));
  };

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      theme = theme === "dark" ? "light" : "dark";
      applyTheme();
      try {
        localStorage.setItem("labguard-theme", theme);
      } catch (error) {
        // The selected theme remains active for this page if storage is unavailable.
      }
    });
  });

  applyTheme();
})();
