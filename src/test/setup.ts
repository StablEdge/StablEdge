/**
 * 组件测试全局 setup。
 *
 * 注意事项：
 *   - 仅由 [vitest.config.ts](../../vitest.config.ts) 的 `dom` project 加载，
 *     node 环境的纯逻辑单测不受影响。
 *   - 此处不 mock 业务 store / `platform/*`：那些 mock 由各组件测试按需声明，
 *     避免“setup 顺手 mock 了某个跨进程入口，结果让真正用到该入口的 spec 失效”
 *     这种隐性回归。
 *   - 每个用例结束取消 UI 偏好的防抖保存（见下方 afterEach），定时器不跨用例文件。
 *   - 仅修补 jsdom 缺失的浏览器 API：`matchMedia` / `ResizeObserver` /
 *     `IntersectionObserver` / `scrollTo` / Canvas `getContext`。这些 polyfill
 *     不会让宿主行为变化，纯粹是把 jsdom 不实现的 API 兜成 noop。
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(async () => {
  cleanup();
  // 动态导入：拿到的是本用例文件里那一份 store（带本文件的 mock），且不会在 setup 阶段
  // 抢先加载 platform/* 让各文件的 vi.mock 失效。文件把整个 store mock 掉、没有这个导出时跳过。
  try {
    const prefs = await import("../stores/uiPreferencesStore");
    prefs.cancelPendingUiPrefSavesForTest();
  } catch {
    // 本文件 mock 了 uiPreferencesStore：没有真实的防抖定时器可清。
  }
});

if (typeof window !== "undefined") {
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }

  if (typeof window.scrollTo !== "function") {
    Object.defineProperty(window, "scrollTo", {
      writable: true,
      value: () => {},
    });
  }

  type ObserverCtor = new (callback: (entries: unknown[], observer: unknown) => void) => {
    observe: () => void;
    unobserve: () => void;
    disconnect: () => void;
    takeRecords?: () => unknown[];
  };

  class NoopObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  if (typeof (globalThis as Record<string, unknown>).ResizeObserver !== "function") {
    (globalThis as Record<string, unknown>).ResizeObserver =
      NoopObserver as unknown as ObserverCtor;
  }

  if (typeof (globalThis as Record<string, unknown>).IntersectionObserver !== "function") {
    (globalThis as Record<string, unknown>).IntersectionObserver =
      NoopObserver as unknown as ObserverCtor;
  }

  // jsdom 不实现 canvas 渲染上下文；登录页 LoginBackground 探测 webgl2 / EXT_color_buffer_float
  // 失败时会优雅 return，本 polyfill 强制返回 null 让其早返回，避免 jsdom 抛 "not implemented"。
  const canvasProto = typeof HTMLCanvasElement !== "undefined" ? HTMLCanvasElement.prototype : null;
  if (canvasProto && !("__p10ComponentTestCanvasPatched" in canvasProto)) {
    Object.defineProperty(canvasProto, "__p10ComponentTestCanvasPatched", { value: true });
    canvasProto.getContext = (() => null) as typeof canvasProto.getContext;
  }
}

vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
  setTimeout(() => cb(performance.now()), 0),
);
vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
