/**
 * 「外观 = 跟随系统」用的系统主题来源：同步初值、`matchMedia` 兜底订阅、宿主原生查询与事件。
 * 从 `themeStore.ts` 按职责拆出；写回 store 由调用方传回调，这里不引 store。
 */
import { CMD } from "../platform/commands";
import { invokeCommand } from "../platform/invoke";
import { EVENT } from "../platform/events";
import { listenHostEvent, type UnlistenFn } from "../platform/listen";

const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * 在无 `window` / 无 `matchMedia` 的环境（Node、Vitest jsdom 关闭等）默认
 * 返回 false，避免 SSR / 测试 import 即崩。
 *
 * **已知局限**：`matchMedia` 反映的是 WebView 对 `prefers-color-scheme` 媒体
 * 查询的自行实现，首帧可能与 OS 实际主题不一致。仅作为模块初始化的**同步**
 * 占位值——[`initNativeSystemTheme`] 会在随后用 `window_get_system_theme`
 * 原生查询立即校正一次。
 */
export function getInitialSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia(SYSTEM_DARK_QUERY).matches;
  } catch {
    return false;
  }
}

/**
 * 注册唯一一份 `matchMedia` `change` 监听器，作为非 Tauri 环境（单测 / web
 * 预览）的兜底路径。返回 unsubscribe 以便测试 / HMR 清理；当前不在生产路径
 * 调用 unsubscribe（应用全程保持订阅）。
 *
 * 生产环境下的主路径是 [`initNativeSystemTheme`]（`window_get_system_theme`
 * 命令 + `EVENT.HOST.SYSTEM_THEME_CHANGED` 事件），两者可以共存：正常情况下
 * 二者反映同一个 OS 真实状态，不会互相打架。
 */
export function subscribeSystemTheme(onChange: (next: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  let mql: MediaQueryList;
  try {
    mql = window.matchMedia(SYSTEM_DARK_QUERY);
  } catch {
    return () => {};
  }
  const handler = (e: MediaQueryListEvent) => onChange(e.matches);
  mql.addEventListener("change", handler);
  return () => mql.removeEventListener("change", handler);
}

/**
 * "外观 = 跟随系统"的**真实**系统查询与持续感知。
 *
 * 修复的是旧实现的伪占位问题：`matchMedia` 只是 WebView 对该媒体查询的自
 * 行实现，初始值可能与系统实际主题不一致，`change` 事件在部分 WebView2
 * 版本上也不总能可靠触发。这里改为：
 * 1. 启动时向宿主要一次 `window_get_system_theme`（Tauri `Window::theme()`，
 *    Windows 走 `DwmGetWindowAttribute` / 注册表 `AppsUseLightTheme`）立即
 *    校正初值；
 * 2. 订阅 `EVENT.HOST.SYSTEM_THEME_CHANGED`（宿主 `WindowEvent::ThemeChanged`
 *    转发）以后续持续感知系统切换。
 *
 * 非 Tauri 环境（单测 / web 预览）下 `invokeCommand` / `listenHostEvent` 会
 * 拒绝，两处 `catch` 静默吞掉，保留 `matchMedia` 兜底路径不受影响。
 */
export function initNativeSystemTheme(onChange: (next: boolean) => void): () => void {
  let unlisten: UnlistenFn | undefined;
  let disposed = false;

  // 两处调用都包一层同步 `try/catch`：不仅是 Promise 可能 reject（非 Tauri
  // 环境下 `@tauri-apps/api` 的真实行为），单测里对 `platform/invoke` /
  // `platform/listen` 的**部分** `vi.mock` 也可能让这两个导出直接变成
  // `undefined`——此时"调用 undefined"是同步抛错，只挂 `.catch()` 接不住。
  try {
    void invokeCommand<string>(CMD.WINDOW_GET_SYSTEM_THEME)
      .then((theme) => {
        if (!disposed) onChange(theme === "dark");
      })
      .catch(() => {
        // best-effort：非 Tauri 环境 / 冷启动窗口未就绪，保留 matchMedia 初值。
      });
  } catch {
    // best-effort：见上方注释。
  }

  try {
    void listenHostEvent(EVENT.HOST.SYSTEM_THEME_CHANGED, (event) => {
      onChange(event.payload === "dark");
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // best-effort：非 Tauri 环境，无原生事件可订阅。
      });
  } catch {
    // best-effort：见上方注释。
  }

  return () => {
    disposed = true;
    unlisten?.();
  };
}
