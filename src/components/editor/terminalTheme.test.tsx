import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { THEME_TOKEN } from "../../shared/theme/themeTokens";
import { useUserThemeStore } from "../../features/theme/store/userThemeStore";
import { terminalTheme, useTerminalThemeVersion } from "./terminalTheme";

const root = document.documentElement;

afterEach(() => {
  root.removeAttribute("style");
  root.classList.remove("dark");
});

describe("terminalTheme", () => {
  it("falls back to the built-in palette when the CSS variables are missing", () => {
    expect(terminalTheme(false).foreground).toBe("#18181b");
    expect(terminalTheme(true).foreground).toBe("#d8d8de");
    expect(terminalTheme(true).scrollbarSliderBackground).toBe("rgba(255, 255, 255, 0.15)");
  });

  it("reads the theme variables and converts them to hex", () => {
    root.style.setProperty(THEME_TOKEN.TERMINAL_FG, "#112233");
    root.style.setProperty(THEME_TOKEN.TERMINAL_CURSOR, "rgb(1, 2, 3)");
    root.style.setProperty(THEME_TOKEN.SCROLLBAR_THUMB, "rgba(0, 0, 0, 0.5)");
    const theme = terminalTheme(false);
    expect(theme.foreground).toBe("#112233");
    expect(theme.cursor).toBe("#010203");
    expect(theme.scrollbarSliderBackground).toBe("#00000080");
    // 主题没给的项和 ANSI 色保持内置值。
    expect(theme.selectionBackground).toBe("#dbeafe");
    expect(theme.red).toBe("#dc2626");
  });
});

describe("useTerminalThemeVersion", () => {
  it("bumps when the root class or the user theme runtime changes", async () => {
    const { result, unmount } = renderHook(() => useTerminalThemeVersion());
    expect(result.current).toBe(0);
    await act(async () => {
      root.classList.add("dark");
      await Promise.resolve();
    });
    expect(result.current).toBe(1);
    act(() => useUserThemeStore.getState().setRuntime({ fontPrefix: "" }));
    expect(result.current).toBe(2);
    unmount();
  });
});
