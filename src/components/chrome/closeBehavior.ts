import { invokeCommand } from "../../platform/invoke";
import { CMD } from "../../platform/commands";

/**
 * 主窗口关闭行为（点标题栏 × 时）：
 * - `ask`：每次弹出确认（可勾选"记住我的选择"后不再询问）。
 * - `tray`：最小化到系统托盘（桌面右下角）——默认行为，不弹窗。Linux 上桌面没有托盘时宿主改走
 *   退出流程（见 `src-tauri/src/commands/tray_presence.rs`）。
 * - `exit`：直接退出应用。
 *
 * 持久化在 UI 偏好（宿主 ui_prefs），设置页「通用 › 窗口与启动」可改。
 */
export type CloseBehavior = "ask" | "tray" | "exit";

export const PREF_KEY_CLOSE_BEHAVIOR = "window.closeBehavior";
export const DEFAULT_CLOSE_BEHAVIOR: CloseBehavior = "tray";

/** 从 UI 偏好解析关闭行为；非法 / 缺省回退「最小化到托盘」。 */
export function resolveCloseBehavior(values: Record<string, string>): CloseBehavior {
  const raw = values[PREF_KEY_CLOSE_BEHAVIOR];
  if (raw === "ask" || raw === "tray" || raw === "exit") return raw;
  return DEFAULT_CLOSE_BEHAVIOR;
}

/** 托盘右键菜单文案（按当前 UI 语言传给宿主，宿主不做 i18n）。 */
export interface TrayMenuLabels {
  show: string;
  hide: string;
  exit: string;
}

/**
 * 创建（或刷新菜单）常驻托盘图标。宿主 setup 已创建图标；前端在壳层挂载
 * 与 UI 语言切换时调用，仅更新右键菜单文案，不移除图标——保证任意时刻
 * 都可右键退出。主窗口可见时第一项为「隐藏」，收起后为「显示主窗口」。
 */
export async function ensureTrayIcon(labels: TrayMenuLabels): Promise<void> {
  await invokeCommand<void>(CMD.WINDOW_ENSURE_TRAY, {
    showLabel: labels.show,
    hideLabel: labels.hide,
    exitLabel: labels.exit,
  });
}

/** 执行一次已决定的关闭动作（托盘 / 退出）。 */
export async function performCloseAction(
  action: Exclude<CloseBehavior, "ask">,
  labels: TrayMenuLabels,
): Promise<void> {
  if (action === "tray") {
    await invokeCommand<void>(CMD.WINDOW_HIDE_TO_TRAY, {
      showLabel: labels.show,
      hideLabel: labels.hide,
      exitLabel: labels.exit,
    });
    return;
  }
  await invokeCommand<void>(CMD.APP_EXIT);
}
