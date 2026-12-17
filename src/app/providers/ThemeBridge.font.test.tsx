// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

vi.mock("../../platform/pluginWindows", () => ({ isPluginWindowShell: () => true }));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: () => Promise.resolve({ applied: false, effect: "none", reason: "style_solid" }),
  invokeCommand: () => Promise.reject(new Error("not tauri")),
}));

// 同 ThemeBridge.backdrop.test：真实 authStore 会拉起几乎所有 store，冷加载太慢。
vi.mock("../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create(() => ({ scopeRevision: 0 })) };
});

vi.mock("../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: '"StablEdgeCustom", system-ui, sans-serif',
  reloadStoredCustomFont: () => Promise.resolve(""),
  uninstallCustomFontFaces: () => {},
}));

const COLD_IMPORT_TIMEOUT_MS = 30_000;

// 同 ThemeBridge.backdrop.test：冷转译在收集阶段做一次，用例里 resetModules 后只重新求值。
await import("../../i18n");
await import("./ThemeBridge");
await import("../../stores/themeStore");
await import("../../stores/customFontStore");

const HARMONY = "HarmonyOS Sans SC";

async function renderBridge(locale: "zh-CN" | "ko-KR") {
  vi.resetModules();
  const { initI18n } = await import("../../i18n");
  await initI18n(locale);
  const { ThemeBridge } = await import("./ThemeBridge");
  const { useThemeStore } = await import("../../stores/themeStore");
  const { useCustomFontStore } = await import("../../stores/customFontStore");
  render(
    <ThemeBridge>
      <div />
    </ThemeBridge>,
  );
  return { useThemeStore, useCustomFontStore };
}

const root = () => document.documentElement;

describe("ThemeBridge 写到根节点的界面字体", { timeout: COLD_IMPORT_TIMEOUT_MS }, () => {
  beforeEach(() => {
    localStorage.clear();
    root().removeAttribute("style");
  });

  it("默认（对话字体跟随界面字体）走 --font-sans，zh-CN 下首位是鸿蒙", async () => {
    const { useThemeStore } = await renderBridge("zh-CN");
    expect(useThemeStore.getState().chatFontFamily).toBe("default");
    expect(root().style.fontFamily).toBe("var(--font-sans)");
    expect(root().style.getPropertyValue("--font-sans").startsWith(`"${HARMONY}"`)).toBe(true);
  });

  it("ko-KR 界面的默认字体栈里没有鸿蒙", async () => {
    await renderBridge("ko-KR");
    expect(root().style.fontFamily).toBe("var(--font-sans)");
    expect(root().style.getPropertyValue("--font-sans")).not.toContain(HARMONY);
  });

  it("切回「系统默认」生效的是原系统字体栈；自定义字体优先于预设", async () => {
    const { useThemeStore, useCustomFontStore } = await renderBridge("zh-CN");
    act(() => useThemeStore.getState().setFontFamily("system"));
    expect(root().style.fontFamily).toBe("system-ui, sans-serif");
    act(() => useCustomFontStore.setState({ active: true, label: "霞鹜文楷" }));
    expect(root().style.fontFamily).toContain("StablEdgeCustom");
  });
});
