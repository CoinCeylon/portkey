export type ThemeMode = "light" | "dark";
const preferenceKey = "portkey:theme";

// Runs before the first paint. Read the old preference once for existing installations.
export const themeScript = `(() => {
  let theme = new URLSearchParams(location.search).get("theme");
  if (theme !== "dark" && theme !== "light") {
    try {
      theme = localStorage.getItem("${preferenceKey}");
      if (theme !== "dark" && theme !== "light") {
        theme = JSON.parse(localStorage.getItem("portkey:v3") || "{}")?.theme;
      }
    } catch {}
  }
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
})();`;

export function applyTheme(theme: ThemeMode) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = getComputedStyle(root).getPropertyValue("--color-canvas").trim();

  const url = new URL(window.location.href);
  const override = url.searchParams.get("theme");
  if (override && override !== theme && (override === "dark" || override === "light")) {
    // A link can set the initial theme. A subsequent toggle must survive reloading that link.
    url.searchParams.set("theme", theme);
    window.history.replaceState(window.history.state, "", url);
  }
  try {
    window.localStorage.setItem(preferenceKey, theme);
  } catch {
    // Restricted storage must not prevent in-page theme changes.
  }
}
