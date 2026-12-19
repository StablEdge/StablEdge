/**
 * mac 分支专属宿主命令的 args / result 契约：系统通知授权、电脑控制隐私授权（system_privacy）、
 * 合盖继续工作（lid_awake，保护清单 §47）、复制图片（clipboard_image，§61）。
 *
 * 0.4.6 合并时 domode 把 voice_input / desktop_notification 的契约拆到按域文件，mac 这几条随之
 * 从 `commands.ts` 拆出，经 `interface CommandContracts extends` 合并；命令名常量仍登记在
 * `commands.ts` 的 `CMD` 字典。Windows 上这些命令不会被调用（宿主侧多为 unsupported / no-op）。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export interface MacosCommandContracts {
  // ---- desktop_notification（macOS UNUserNotificationCenter 授权） ----
  desktop_notification_authorization: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["desktopNotificationAuthorization"]>;
  };
  desktop_notification_request_authorization: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["desktopNotificationRequestAuthorization"]>;
  };
  desktop_notification_open_settings: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["desktopNotificationOpenSettings"]>;
  };

  // ---- system_privacy ----
  system_privacy_status: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["systemPrivacyStatus"]>;
  };
  system_privacy_request: {
    args: { kind: Parameters<G["systemPrivacyRequest"]>[0] };
    result: GeneratedCommandResult<G["systemPrivacyRequest"]>;
  };
  system_privacy_open_settings: {
    args: { kind: Parameters<G["systemPrivacyOpenSettings"]>[0] };
    result: GeneratedCommandResult<G["systemPrivacyOpenSettings"]>;
  };

  // ---- lid_awake ----
  lid_awake_status: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["lidAwakeStatus"]>;
  };
  lid_awake_set: {
    args: { patch: Parameters<G["lidAwakeSet"]>[0] };
    result: GeneratedCommandResult<G["lidAwakeSet"]>;
  };
  lid_awake_open_login_items: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["lidAwakeOpenLoginItems"]>;
  };
  lid_awake_uninstall: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["lidAwakeUninstall"]>;
  };

  // ---- clipboard_image ----
  clipboard_write_image: {
    args: { base64Png: Parameters<G["clipboardWriteImage"]>[0] };
    result: GeneratedCommandResult<G["clipboardWriteImage"]>;
  };
}
