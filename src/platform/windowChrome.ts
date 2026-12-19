/**
 * 主窗口"装饰态"（全屏 / resize 事件）的 Tauri 收敛点。
 *
 * 对应 `docs/工程化落地标准.md` §7.4：chrome / 布局组件**禁止**直接
 * `import ... from "@tauri-apps/api/window"`，这类原生窗口能力一律经
 * `src/platform/*` 收敛。`CustomTitlebar` 用它感知 macOS 进入/退出原生全屏，
 * 以便联动隐藏左上角交通灯的占位空白。
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { logger } from "./log";

/** 查询主窗口当前是否处于原生全屏态；失败时按"非全屏"兜底。 */
export async function isWindowFullscreen(): Promise<boolean> {
  try {
    return await getCurrentWindow().isFullscreen();
  } catch (e) {
    logger.warn(`查询窗口全屏状态失败: ${String(e)}`);
    return false;
  }
}

/** 查询主窗口当前是否处于最大化态；失败时按"未最大化"兜底。 */
export async function isWindowMaximized(): Promise<boolean> {
  try {
    return await getCurrentWindow().isMaximized();
  } catch (e) {
    logger.warn(`查询窗口最大化状态失败: ${String(e)}`);
    return false;
  }
}

/**
 * 订阅主窗口尺寸变化（进入/退出全屏、最大化、用户拖拽改尺寸都会触发）。
 * 返回取消订阅函数；订阅失败时返回 no-op，调用方无需特判。
 */
export async function onWindowResized(cb: () => void): Promise<() => void> {
  try {
    return await getCurrentWindow().onResized(() => cb());
  } catch (e) {
    logger.warn(`订阅窗口 resize 失败: ${String(e)}`);
    return () => {};
  }
}
