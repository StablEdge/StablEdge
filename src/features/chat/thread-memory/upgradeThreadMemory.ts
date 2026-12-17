/**
 * 「升级为项目记忆」：面板不直接写长期记忆，而是以用户身份请 Agent 用 `memory(append, scope=project)`
 * 写入。这样走的是现有的记忆写入审批卡（权限档位、无人值守拦截、回执校验都不变），用户批准后
 * Agent 再删掉这条本对话记忆；用户拒绝则两边都不动。对话正在回答时进预发送队列。
 */
import type { ThreadMemoryEntry } from "../../../generated/commands";
import { tChat } from "../../../i18n/t";
import { sendToThread, type SendToThreadResult } from "../sendToThread";

const UPGRADE_PROMPT_KEY = "threadMemory.upgradePrompt";

export function buildUpgradePrompt(entry: ThreadMemoryEntry): string {
  return tChat(UPGRADE_PROMPT_KEY, {
    id: entry.id,
    revision: entry.revision,
    text: entry.text,
    interpolation: { escapeValue: false },
  });
}

export function upgradeThreadMemory(
  threadId: string,
  entry: ThreadMemoryEntry,
): SendToThreadResult {
  return sendToThread(threadId, buildUpgradePrompt(entry));
}
