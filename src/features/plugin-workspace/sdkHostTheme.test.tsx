import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";

/**
 * 在 jsdom 里执行注入 SDK 的主题片段（`sdk_theme_script.rs` 的 raw string），
 * 验证 ready() 返回值与 host.theme_changed 都会写入 data-theme 与 colorScheme，
 * 以及载荷里 `vars` 的 `--se-*` 变量写入与清除。
 */
const THEME_SCRIPT_SOURCE = "src-tauri/src/plugin/workspace/sdk_theme_script.rs";
const RAW_STRING = /r#"([\s\S]*?)"#/;

type ThemeHandler = (payload: unknown) => void;
type ThemeHarness = {
  applyHostTheme: ThemeHandler;
  emit: (event: string, payload: unknown) => void;
};

function loadThemeScript(): ThemeHarness {
  const rust = readFileSync(resolve(THEME_SCRIPT_SOURCE), "utf8");
  const template = RAW_STRING.exec(rust)?.[1];
  if (!template) throw new Error("sdk_theme_script.rs 中找不到主题片段");
  const source = template
    .replaceAll("{{", "{")
    .replaceAll("}}", "}")
    .replaceAll("{light}", "light")
    .replaceAll("{dark}", "dark")
    .replaceAll("{var_prefix}", "--se-")
    .replaceAll("{host_theme_changed}", PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED);
  const handlers = new Map<string, ThemeHandler[]>();
  const events = {
    on(event: string, handler: ThemeHandler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  };
  // 片段就是宿主注入到插件 iframe 的原样 JS，这里只替换 Rust format! 占位后执行。
  const factory = new Function("events", `${source}\nreturn applyHostTheme;`) as (
    api: typeof events,
  ) => ThemeHandler;
  const applyHostTheme = factory(events);
  return {
    applyHostTheme,
    emit: (event, payload) => handlers.get(event)?.forEach((handler) => handler(payload)),
  };
}

afterEach(() => {
  delete document.documentElement.dataset.theme;
  document.documentElement.removeAttribute("style");
});

const cssVar = (name: string) => document.documentElement.style.getPropertyValue(name);

describe("plugin SDK host theme", () => {
  it("applies the theme returned by ready()", () => {
    const { applyHostTheme } = loadThemeScript();
    applyHostTheme({ theme: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("follows host.theme_changed", () => {
    const { applyHostTheme, emit } = loadThemeScript();
    applyHostTheme({ theme: "dark" });
    emit(PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED, { theme: "light" });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("ignores unknown theme values", () => {
    const { applyHostTheme, emit } = loadThemeScript();
    applyHostTheme({ theme: "light" });
    emit(PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED, { theme: "sepia" });
    applyHostTheme(null);
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("writes --se-* vars and clears the ones the next payload drops", () => {
    const { applyHostTheme, emit } = loadThemeScript();
    applyHostTheme({ theme: "light", vars: { "--se-accent": "#123456", "--se-bg": "#fff" } });
    expect(cssVar("--se-accent")).toBe("#123456");
    expect(cssVar("--se-bg")).toBe("#fff");
    emit(PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED, {
      theme: "dark",
      vars: { "--se-accent": "#654321" },
    });
    expect(cssVar("--se-accent")).toBe("#654321");
    expect(cssVar("--se-bg")).toBe("");
    emit(PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED, { theme: "dark", vars: {} });
    expect(cssVar("--se-accent")).toBe("");
  });

  it("leaves vars alone when the payload has none", () => {
    const { applyHostTheme } = loadThemeScript();
    applyHostTheme({ theme: "light", vars: { "--se-accent": "#123456" } });
    applyHostTheme({ theme: "dark" });
    expect(cssVar("--se-accent")).toBe("#123456");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("ignores non --se-* names and non-string values", () => {
    const { applyHostTheme } = loadThemeScript();
    applyHostTheme({
      theme: "light",
      vars: { "--other": "red", color: "red", "--se-size": 12, "--se-ok": "1px" },
    });
    expect(cssVar("--other")).toBe("");
    expect(document.documentElement.style.color).toBe("");
    expect(cssVar("--se-size")).toBe("");
    expect(cssVar("--se-ok")).toBe("1px");
    applyHostTheme({ theme: "light", vars: ["--se-x"] });
    expect(cssVar("--se-ok")).toBe("1px");
  });
});
