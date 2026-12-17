/**
 * 「关闭主窗口时收起窗口、程序继续运行」这一项在界面上用哪几个文案键。这里只换显示的字：
 * 存下来的设置值在所有系统上都是 `tray`（`components/chrome/closeBehavior.ts`）。
 *
 * Windows、macOS 上托盘一定有，用原来的几句（「最小化到托盘」）。Linux 上托盘在哪由桌面决定，
 * 也可能根本没有（GNOME 默认没有）：宿主在收起那一刻现查，有就收进托盘，没有就走托盘「退出」
 * 那条退出流程（`src-tauri/src/commands/tray_presence.rs`）。前端仍然不查有没有托盘，
 * 所以 Linux 上换成两种情况都说得对的话，不去分。
 */
import { isLinuxHost } from "./hostPlatform";

/** 四处文案各自的键：前两个在 `settings` 命名空间，后两个在 `shell`。 */
export interface CloseToTrayTextKeys {
  /** 设置 › 窗口与启动 ›「关闭主窗口时」下拉里的这一项（`settings`）。 */
  settingsOption: string;
  /**
   * 设置 › 窗口与启动 ›「关闭主窗口时」这一项下面的说明（`settings`）。`null` 是不挂说明：12-01 domode
   * 删了原来那句（复述标题和选项，87f57f2ad）；Linux 这句要讲明没有托盘时会退出，留着。
   */
  settingsDesc: string | null;
  /** 关闭确认框里这个按钮的标题（`shell`）。 */
  dialogTitle: string;
  /**
   * 关闭确认框里这个按钮的说明（`shell`）。`null` 是不挂说明：12-17 Q-615 弹窗每项只留一行字，删了原来那句；
   * Linux 这句要讲明没有托盘时会退出，留着。
   */
  dialogDesc: string | null;
}

const DEFAULT_KEYS: CloseToTrayTextKeys = {
  settingsOption: "system.closeBehavior.option.tray",
  settingsDesc: null,
  dialogTitle: "closeDialog.tray.title",
  dialogDesc: null,
};

const LINUX_KEYS: CloseToTrayTextKeys = {
  settingsOption: "system.closeBehavior.option.trayLinux",
  settingsDesc: "system.closeBehavior.descLinux",
  dialogTitle: "closeDialog.tray.titleLinux",
  dialogDesc: "closeDialog.tray.descLinux",
};

/** 这一项用哪几个文案键；`linux` 不传按本机判定。 */
export function closeToTrayTextKeys(linux: boolean = isLinuxHost()): CloseToTrayTextKeys {
  return linux ? LINUX_KEYS : DEFAULT_KEYS;
}
