/**
 * Linux 线（12-02 合入）带进来的宿主命令：命令名表 `LINUX_CMD` 与有强类型调用的几条契约。
 *
 * 照 `contentAuditCommands.ts` / `cicdCommands.ts` 的做法从 `commands.ts` 拆出（`commands.ts` 的行数基线
 * 只降不升）：check:structure 把 `LINUX_CMD` 和 `CMD` 合起来校验，每条命令恰好一次；契约经
 * `interface CommandContracts extends LinuxCommandContracts` 合并。宿主侧清单在 `codegen/ext_sources.rs`。
 * 这些命令在 Windows、macOS 上也注册，只是回「不适用」或报错，调用方照常按平台分支。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

/** 宿主命令名（表体里不能有花括号，见 scripts/cmd-tables.mjs）。 */
export const LINUX_CMD = {
  /** Skill 脚本沙箱的状态报告；只有 Linux 真的去查，别的平台返回「不适用」。 */
  SANDBOX_STATUS_QUERY: "sandbox_status_query",
  /** Linux：点登录后确认系统钥匙串存得了会话，锁着时请系统弹一次解锁框。 */
  AUTH_KEYRING_PREPARE: "auth_keyring_prepare",
  /** 本机图形性能结论（仅 Linux 探测；低性能时前端锁定低图形模式，其他平台恒为不适用）。 */
  GRAPHICS_CAPABILITY_PROBE: "graphics_capability_probe",
  /** 当前桌面壁纸的模糊小图（仅 Linux GNOME；其他平台恒为不适用）。只给主窗口 / 工作区窗口垫底用。 */
  WINDOW_BACKDROP_WALLPAPER: "window_backdrop_wallpaper",
  /** 能不能盯屏幕、窗口（宿主实测，弹窗列不出画面时说明原因）。 */
  FOCUS_CAPABILITIES: "focus_capabilities",
  /** Wayland 专注：经系统选择框选屏幕 / 窗口、放弃已选、取消正在弹的选择框。 */
  FOCUS_PORTAL_SELECT: "focus_portal_select",
  FOCUS_PORTAL_RELEASE: "focus_portal_release",
  FOCUS_PORTAL_CANCEL: "focus_portal_cancel",
  /** Linux：宿主查更新（清单地址里带本机修订号）；只许主窗口调，见 hostUpdate.ts。 */
  UPDATES_CHECK: "updates_check",
  /** Linux：本机包类型和修订号；只许主窗口调。 */
  UPDATES_PACKAGE_IDENTITY: "updates_package_identity",
  /** Linux：在专用 Chrome 窗口里新开一个标签（仅 http/https；没开着就先启动）。其它平台报错。 */
  BROWSER_TAB_OPEN_SHARED_BROWSER: "browser_tab_open_shared_browser",
  /** Linux：系统文件选择框（GTK 主线程上建，跟随调用窗口）；只由 dialog.ts 调。其它平台报错。 */
  NATIVE_FILE_DIALOG_PICK: "native_file_dialog_pick",
} as const;

/** 生成签名的位置参数元组。 */
type P<K extends keyof G> = Parameters<G[K]>;
/** 生成签名的成功返回体（`null` 压回 `void`）。 */
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface LinuxCommandContracts {
  auth_keyring_prepare: { result: R<"authKeyringPrepare"> };
  focus_capabilities: { args: undefined; result: R<"focusCapabilities"> };
  focus_portal_select: {
    args: { monitor: P<"focusPortalSelect">[0]; window: P<"focusPortalSelect">[1] };
    result: R<"focusPortalSelect">;
  };
  focus_portal_release: {
    args: { target: P<"focusPortalRelease">[0]; forget: P<"focusPortalRelease">[1] };
    result: R<"focusPortalRelease">;
  };
  focus_portal_cancel: { args: undefined; result: R<"focusPortalCancel"> };
  browser_tab_open_shared_browser: {
    args: { url: P<"browserTabOpenSharedBrowser">[0] };
    result: R<"browserTabOpenSharedBrowser">;
  };
  native_file_dialog_pick: {
    args: { request: P<"nativeFileDialogPick">[0] };
    result: R<"nativeFileDialogPick">;
  };
}
