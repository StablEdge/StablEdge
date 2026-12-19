import { useEffect } from "react";

import { CMD } from "../../platform/commands";
import { invokeCommand, isTauriRuntime } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isMacOS } from "../../platform/os";

/**
 * macOS：应用启动即在系统菜单栏常驻 SE 托盘图标（幂等，永不移除）。
 *
 * 与 Windows 的「关闭时最小化到托盘」不同——本托盘无论主窗口显示或隐藏都
 * 一直在菜单栏：左键单击切换主窗口显隐，右键菜单提供「显示主窗口」/「退出」。
 * 菜单文案随当前 UI 语言下发给宿主（宿主不做 i18n）。
 *
 * 非 macOS / 非 Tauri 运行时均为 no-op（宿主命令在非 macOS 也是 no-op 兜底）。
 */
export function useMacOSMenubarTray(labels: { show: string; exit: string }): void {
  const { show, exit } = labels;
  useEffect(() => {
    if (!isTauriRuntime() || !isMacOS()) return;
    void invokeCommand<void>(CMD.WINDOW_MACOS_ENSURE_TRAY, {
      showLabel: show,
      exitLabel: exit,
    }).catch((error) => logger.warn(`创建 macOS 菜单栏托盘失败（不阻断使用）: ${String(error)}`));
  }, [show, exit]);
}
