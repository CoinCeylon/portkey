import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { applyTheme, themeScript } from "../src/lib/theme.ts";

function firstPaint(search: string, storage: Pick<Storage, "getItem">) {
  const root = { dataset: { theme: "light" } };
  runInNewContext(themeScript, {
    URLSearchParams, document: { documentElement: root }, location: { search }, localStorage: storage,
  });
  return root.dataset.theme;
}

test("first paint respects valid links, existing preferences and unavailable storage", () => {
  const legacy = { getItem: (key: string) => key === "portkey:v3" ? '{"theme":"dark"}' : null };
  assert.equal(firstPaint("", legacy), "dark");
  assert.equal(firstPaint("?theme=invalid", legacy), "dark");
  assert.equal(firstPaint("?theme=light", legacy), "light");
  assert.equal(firstPaint("", { getItem: () => "corrupt" }), "light");
  const denied = { getItem: () => { throw new Error("Storage unavailable"); } };
  assert.equal(firstPaint("", denied), "light");
  assert.equal(firstPaint("?theme=dark", denied), "dark");
});

test("a manual switch survives navigation and reloading an opposite-theme link", (t) => {
  const preferences = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => preferences.get(key) ?? null,
    setItem: (key: string, value: string) => preferences.set(key, value),
  };
  let url = new URL("http://localhost/login?role=host&theme=light#form");
  const root = { dataset: { theme: "light" } };
  const meta = { content: "" };
  const browser = {
    document: { documentElement: root, querySelector: () => meta },
    getComputedStyle: () => ({ getPropertyValue: () => "#060d24" }),
    window: {
      localStorage, location: url,
      history: { replaceState: (_state: unknown, _title: string, next: URL) => { url = next; } },
    },
  };
  for (const [key, value] of Object.entries(browser)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  applyTheme("dark");
  assert.equal(root.dataset.theme, "dark");
  assert.equal(meta.content, "#060d24");
  assert.equal(url.searchParams.get("role"), "host");
  assert.equal(url.hash, "#form");
  assert.equal(firstPaint(url.search, localStorage), "dark");
  assert.equal(firstPaint("", localStorage), "dark");
});
