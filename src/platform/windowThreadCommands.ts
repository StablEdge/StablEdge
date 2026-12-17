/**
 * 多窗口「对话归窗口」宿主命令的 args / result 契约（0.4.7，`commands/window_threads.rs`）。
 *
 * 与 `qrCodeCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典，前端薄封装见 `windowIdentity.ts`。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export interface WindowThreadCommandContracts {
  /** 新建工作区窗口并打开该对话（`null` = 空窗口）；已在别的窗口打开报 `THREAD_IN_OTHER_WINDOW`。 */
  thread_open_in_new_window: {
    args: { threadId: Parameters<G["threadOpenInNewWindow"]>[0] };
    result: GeneratedCommandResult<G["threadOpenInNewWindow"]>;
  };
  /** 把打开着该对话的另一个窗口拉到前台；没有时报 `THREAD_NOT_IN_OTHER_WINDOW`。 */
  thread_focus_owner_window: {
    args: { threadId: Parameters<G["threadFocusOwnerWindow"]>[0] };
    result: GeneratedCommandResult<G["threadFocusOwnerWindow"]>;
  };
  /** 上报调用窗口打开的全部对话，宿主整组替换登记；别的窗口占着的放进 `rejected`。 */
  window_threads_sync: {
    args: { threadIds: Parameters<G["windowThreadsSync"]>[0] };
    result: GeneratedCommandResult<G["windowThreadsSync"]>;
  };
  /** 除调用窗口外各窗口打开着的对话。 */
  window_thread_owners: { result: GeneratedCommandResult<G["windowThreadOwners"]> };
  /** 新窗口启动时取一次「为哪条对话而开」，取后清掉；`main` 与空窗口为 `null`。 */
  window_boot_thread: { result: GeneratedCommandResult<G["windowBootThread"]> };
}
