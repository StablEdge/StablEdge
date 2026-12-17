/**
 * 对话里插件暂停卡片「继续」（Q312 乙）命令的 args / result 契约，经 `CommandContracts extends
 * PluginControlCommandContracts` 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 签名引用宿主 codegen 生成的 `CommandSignatures`（`pluginControl*`）。前端只见宿主生成的
 * `card_id`，插件的 resume_token 不出宿主内存表。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface PluginControlCommandContracts {
  /** 卡片是否还能继续：`{ card_id, state: "active" | "expired" }`。拿不到插件答复时也是 expired。 */
  plugin_control_status: {
    args: { cardId: P<"pluginControlStatus">[0] };
    result: R<"pluginControlStatus">;
  };
  /** 点「继续」：成功返回宿主常量拼好的系统消息正文，前端以 `plugin_resume` 系统轮发出。 */
  plugin_control_resume: {
    args: { threadId: P<"pluginControlResume">[0]; cardId: P<"pluginControlResume">[1] };
    result: R<"pluginControlResume">;
  };
}
