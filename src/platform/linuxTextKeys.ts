/**
 * 原文按 Windows 的说法写、Linux 上要换一句话的文案键。Windows、macOS 上照旧用原来的键，显示不变；
 * Linux 上换成表里的键。只换显示的字，动作不变。要换的是这几类说法：
 * - 「资源管理器」/ File Explorer：Linux 的文件管理器因桌面而异（Nautilus、Dolphin…），只说「文件管理器」；
 * - 「收到任务栏」「任务栏、Alt+F4」：GNOME 没有任务栏，最小化的窗口从活动概览找回；
 * - 「Windows、Program Files」：Linux 上全局模式拦的是另一组目录
 *   （`src-tauri/src/security/fs_guard/scope.rs` 的 `system_blocked_paths`）；
 * - 「PowerShell / CMD」：Linux 上本地终端只有 Bash；
 * - 专注弹窗「没有可以锁定的窗口」：Linux 上宿主不列显示器和窗口（`focus::capture::list_windows`、
 *   `screen_capture` 的 Linux 分支直接返回空），要说明只能盯终端和日志文件；
 * - 全局工作目录「磁盘根目录」：Linux 没有盘符，宿主拦的是根目录 /、主目录及其上级、系统目录
 *   （`src-tauri/src/storage/projects_home.rs` 的 `set_projects_home`、`system_blocked_roots`）。
 *
 * 新键和原键在同一个命名空间，调用方照旧用自己命名空间的 `t`。关闭主窗口时「收起」那一项
 * 另有三句，见 `closeToTrayText.ts`。
 */
import { isLinuxHost } from "./hostPlatform";

/** 一条替换：命名空间、原键（Windows / macOS 用）、Linux 上换用的键。 */
export interface LinuxTextKeyEntry {
  ns: string;
  key: string;
  linuxKey: string;
}

export const LINUX_TEXT_KEY_TABLE: readonly LinuxTextKeyEntry[] = [
  { ns: "chat", key: "tool.openFolder", linuxKey: "tool.openFolderLinux" },
  {
    ns: "chat",
    key: "focus.terminal.exitCodeScope",
    linuxKey: "focus.terminal.exitCodeScopeLinux",
  },
  {
    ns: "common",
    key: "openWith.error.FS_OPEN_EXECUTABLE_BLOCKED",
    linuxKey: "openWith.error.executableBlockedLinux",
  },
  { ns: "settings", key: "general.fsWatch.desc", linuxKey: "general.fsWatch.descLinux" },
  { ns: "settings", key: "agent.scope.fullWarning", linuxKey: "agent.scope.fullWarningLinux" },
  { ns: "shell", key: "globalFolder.emptyHint", linuxKey: "globalFolder.emptyHintLinux" },
  {
    ns: "shell",
    key: "globalFolder.errors.systemRoot",
    linuxKey: "globalFolder.errors.systemRootLinux",
  },
  { ns: "shell", key: "hideShortcut.minimize.desc", linuxKey: "hideShortcut.minimize.descLinux" },
  { ns: "workspace", key: "files.menu.reveal", linuxKey: "files.menu.revealLinux" },
  { ns: "workspace", key: "tabMenu.revealInOs", linuxKey: "tabMenu.revealInOsLinux" },
];

const LINUX_KEY_BY_KEY: ReadonlyMap<string, string> = new Map(
  LINUX_TEXT_KEY_TABLE.map((entry) => [entry.key, entry.linuxKey]),
);

/** 本系统上 `key` 该用哪个文案键：表里没有的键原样返回；`linux` 不传按本机判定。 */
export function hostTextKey(key: string, linux: boolean = isLinuxHost()): string {
  if (!linux) return key;
  return LINUX_KEY_BY_KEY.get(key) ?? key;
}
