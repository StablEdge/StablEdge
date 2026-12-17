/**
 * 系统通知（desktop_notification 域）宿主命令的 args / result 契约。
 *
 * 从 `commands.ts` 拆出，经 `interface CommandContracts extends` 合并；命令名常量登记在
 * `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export interface DesktopNotifyCommandContracts {
  desktop_notify: {
    args: { request: Parameters<G["desktopNotify"]>[0] };
    result: GeneratedCommandResult<G["desktopNotify"]>;
  };
  desktop_notify_retract: {
    args: { request: Parameters<G["desktopNotifyRetract"]>[0] };
    result: GeneratedCommandResult<G["desktopNotifyRetract"]>;
  };
  desktop_notify_open_os_settings: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["desktopNotifyOpenOsSettings"]>;
  };
  desktop_notify_report_view: {
    args: { threadIds: Parameters<G["desktopNotifyReportView"]>[0] };
    result: GeneratedCommandResult<G["desktopNotifyReportView"]>;
  };
  /** 企业通知内容上限（R9）；之后订 `notify_policy_changed`，负载同返回值。 */
  notify_policy_get: {
    args: Record<string, never>;
    result: GeneratedCommandResult<G["notifyPolicyGet"]>;
  };
}
