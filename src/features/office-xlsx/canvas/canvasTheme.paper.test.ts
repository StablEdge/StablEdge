// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCanvasPalette, refreshPalette } from "./canvasTheme";

/** 深色主题下 index.css 给出的取值（只列画布会读的几个）。 */
const DARK_VARS: Record<string, string> = {
  "--surface": "#09090b",
  "--fg": "#d8d8de",
  "--fg-muted": "#9a9aa4",
  "--wna-primary": "#1677ff",
  "--xlsx-header-bg": "#27272a",
  "--doc-paper-bg": "#ffffff",
  "--doc-paper-ink": "#18181b",
  "--doc-paper-gridline": "#e0e0e3",
};

function useThemeVars(vars: Record<string, string>): void {
  vi.spyOn(window, "getComputedStyle").mockReturnValue({
    getPropertyValue: (name: string) => vars[name] ?? "",
  } as CSSStyleDeclaration);
  refreshPalette();
}

describe("画布配色：格子区是文档纸面，表头跟主题", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    refreshPalette();
  });

  it("深色主题下无填充格的底色、默认字色、网格线取纸面 token", () => {
    useThemeVars(DARK_VARS);
    const palette = readCanvasPalette();
    expect(palette.background).toBe(DARK_VARS["--doc-paper-bg"]);
    expect(palette.text).toBe(DARK_VARS["--doc-paper-ink"]);
    expect(palette.gridline).toBe(DARK_VARS["--doc-paper-gridline"]);
    expect(palette.drawCellFills).toBe(true);
  });

  it("表头仍跟主题：表头底、分隔线、选中表头都按深色表面算", () => {
    useThemeVars(DARK_VARS);
    const palette = readCanvasPalette();
    expect(palette.headerBackground).toBe(DARK_VARS["--xlsx-header-bg"]);
    expect(palette.headerText).toBe(DARK_VARS["--fg-muted"]);
    expect(palette.headerGridline).not.toBe(palette.gridline);
    // 深色表面混 14% 浅色字，仍是深色分隔线
    expect(palette.headerGridline).toMatch(/^rgba\((\d|[1-4]\d), /);
    expect(palette.headerSelectedBackground).toMatch(/^rgba\((\d|[1-4]\d), /);
  });

  it("没定义纸面网格线时按纸面墨色混出浅灰线", () => {
    const { "--doc-paper-gridline": _unused, ...rest } = DARK_VARS;
    useThemeVars(rest);
    expect(readCanvasPalette().gridline).toMatch(/^rgba\(2[0-4]\d, /);
  });
});
