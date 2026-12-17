/**
 * 模板任务落盘：只走现有 `task_save`（与画布保存、`toggleEnabled` 同一路径），
 * 不新增命令。Rust 侧照常执行结构校验与无人值守校验。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import type { TaskDefinition } from "../types";

export async function saveTemplateTask(definition: TaskDefinition): Promise<void> {
  const scopeToken = requireAccountScopeToken();
  await invokeCmd(CMD.TASK_SAVE, { definition, scopeToken });
}
