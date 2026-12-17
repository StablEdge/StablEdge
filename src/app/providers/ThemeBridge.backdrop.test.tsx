// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { PERSIST_KEY } from "../../platform/storage";
import { CMD } from "../../platform/commands";
import { BACKDROP_STYLE_ATTR } from "../../shared/theme/backdropStyle";

const invokeCmd = vi.fn();
const pluginWindowShell = { value: false };

vi.mock("../../platform/pluginWindows", () => ({
  isPluginWindowShell: () => pluginWindowShell.value,
}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: () => Promise.reject(new Error("not tauri")),
}));

// ThemeBridge 只订阅 `scopeRevision`。真实 authStore 会经 resetUserStores 拉起几乎所有 store，
// 每个用例 resetModules 后都要重新求值：单跑冷加载约 18s，并发全量下单次 import 实测 1–37s，
// 用例超时后没跑完的 renderBridge 还会在下一个用例里挂上旧桥、拿默认档位调用共享的
// invokeCmd，并把旧 store 的状态写回 localStorage，连带下一个用例失败。
vi.mock("../../stores/authStore", async () => {
  const { create } = await import("zustand");
  return { useAuthStore: create(() => ({ scopeRevision: 0 })) };
});

vi.mock("../../shared/theme/customFont", () => ({
  CUSTOM_FONT_STACK: "system-ui",
  reloadStoredCustomFont: () => Promise.resolve(""),
  uninstallCustomFontFaces: () => {},
}));

function backdropCalls(): unknown[] {
  return invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.WINDOW_SET_BACKDROP).map((c) => c[1]);
}

async function renderBridge() {
  vi.resetModules();
  const { ThemeBridge } = await import("./ThemeBridge");
  const { useThemeStore } = await import("../../stores/themeStore");
  render(
    <ThemeBridge>
      <div />
    </ThemeBridge>,
  );
  return useThemeStore;
}

// 每个用例都 resetModules 后重新加载 ThemeBridge（antd 是外部依赖不重算，但首个用例要冷转译）。
const COLD_IMPORT_TIMEOUT_MS = 30_000;

// 冷转译放到收集阶段做一次：转译结果由 vitest 服务端缓存，resetModules 只清求值缓存，
// 之后每个用例重新 import 只是重新求值（几十毫秒）。不预热时整张依赖图的转译都算进
// 第一个用例的超时里，全量并发下转译排队，实测单次到过 57s（Linux staging 11-26）。
await import("./ThemeBridge");
await import("../../stores/themeStore");

describe("ThemeBridge 把窗口背景档位交给宿主", { timeout: COLD_IMPORT_TIMEOUT_MS }, () => {
  beforeEach(() => {
    localStorage.clear();
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue({ applied: false, effect: "none", reason: "style_solid" });
    document.documentElement.removeAttribute(BACKDROP_STYLE_ATTR);
    pluginWindowShell.value = false;
  });

  it("插件窗口（含透明无框）不调用 window_set_backdrop，也不写实色兜底标记", async () => {
    pluginWindowShell.value = true;
    document.documentElement.removeAttribute("data-native-backdrop");
    await renderBridge();
    await waitFor(() => expect(document.documentElement.classList.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(backdropCalls()).toEqual([]);
    expect(document.documentElement.dataset.nativeBackdrop).toBeUndefined();
  });

  it("启动时第一次调用就带上持久化的纯色档位，不会先按默认套一次磨砂", async () => {
    localStorage.setItem(
      PERSIST_KEY.THEME_STORAGE,
      JSON.stringify({ state: { mode: "light", backdropStyle: "solid" }, version: 0 }),
    );
    await renderBridge();
    await waitFor(() => expect(backdropCalls().length).toBeGreaterThan(0));
    expect(backdropCalls()[0]).toEqual({ dark: false, style: "solid" });
    expect(document.documentElement.getAttribute(BACKDROP_STYLE_ATTR)).toBe("solid");
  });

  it("低图形模式下按纯色传给宿主，关掉后恢复用户选的档位", async () => {
    localStorage.setItem(
      PERSIST_KEY.THEME_STORAGE,
      JSON.stringify({
        state: { mode: "light", backdropStyle: "clear", lowGraphics: true },
        version: 0,
      }),
    );
    const store = await renderBridge();
    await waitFor(() => expect(backdropCalls().length).toBeGreaterThan(0));
    expect(backdropCalls()[0]).toEqual({ dark: false, style: "solid" });

    store.getState().setLowGraphics(false);
    await waitFor(() => expect(backdropCalls().at(-1)).toEqual({ dark: false, style: "clear" }));
    expect(document.documentElement.getAttribute(BACKDROP_STYLE_ATTR)).toBe("clear");
  });

  it("宿主返回 disabled（Win10 专版）时记下来，生效档位改为纯色", async () => {
    invokeCmd.mockResolvedValue({ applied: false, effect: "none", reason: "disabled" });
    const store = await renderBridge();
    await waitFor(() => expect(store.getState().nativeBackdropDisabled).toBe(true));
    await waitFor(() =>
      expect(document.documentElement.getAttribute(BACKDROP_STYLE_ATTR)).toBe("solid"),
    );
  });
});
