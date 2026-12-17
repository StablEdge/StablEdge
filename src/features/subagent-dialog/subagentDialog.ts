/**
 * 用户在子代理标签页里说话（方案 §2.3）：按子代理当前状态决定能不能发、发到哪儿。
 *
 * | 状态 | 发送效果 |
 * |---|---|
 * | 运行中 / 等主 Agent 回答，且可插话 | `agent_workers_steer`：作为插话进它的收件箱 |
 * | 已交付、实例还在、允许用户对话 | `agent_workers_message`：在同一实例上后台续一轮，做完不唤醒主 Agent |
 * | 其余（不可插话、已结束、Team 成员线程、重启后） | 只读 |
 *
 * 判断只看 `subagentTabs` 里由 worker_* 事件维护的状态，不按线程前缀放行：Team 成员线程
 * （`subagent-team-*`）也命中子代理前缀，但没有这些状态，保持只读。
 */
import type { SendMessageOptions, SubagentTabMeta } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type { ChatState } from "../../stores/chatState";
import { notifyTerminalBackgroundStart } from "../background-subagents/terminalBackground";

export type SubagentDialogMode = "steer" | "message";

/** Team 成员隐藏线程 id 前缀（sidecar `app/agent/team/member_run.member_thread_id`）。 */
const TEAM_MEMBER_THREAD_PREFIX = "subagent-team-";

/** sidecar 不可达等宿主侧失败时记的错误码（不在 sidecar 的码表里）。 */
export const SUBAGENT_DIALOG_SEND_FAILED = "send_failed";

type ChatSetter = (partial: (state: ChatState) => Partial<ChatState>) => void;

interface DialogResult {
  ok?: boolean;
  error?: { code?: string; message?: string };
}

export function subagentDialogMode(meta: SubagentTabMeta | undefined): SubagentDialogMode | null {
  if (!meta?.workerId || !meta.parentThreadId) return null;
  // Team 成员线程今天就没有这些能力字段；这里再显式挡一道，不依赖字段恰好缺失。
  if (meta.threadId.startsWith(TEAM_MEMBER_THREAD_PREFIX)) return null;
  if ((meta.phase === "running" || meta.phase === "waiting") && meta.steerable) return "steer";
  if (meta.phase === "idle" && meta.interactive) return "message";
  return null;
}

/**
 * 只有用户在输入框里发的一条纯文字消息能转给子代理。续跑、压缩、系统发起的发送，以及带附件、
 * 技能、@提及、「/」能力引用、计划或选区引用的消息都不转（插话与续聊只带文字，其余内容会被丢掉）。
 * Host 自动附带的插件绑定不算。
 */
export function isPlainTextSend(options: SendMessageOptions): boolean {
  if (options.resume || options.compactOnly || options.harnessResume || options.systemOrigin) {
    return false;
  }
  const extras = [
    options.imageAttachments,
    options.explicitSkills,
    options.mentionUsers,
    options.codeReferences,
    options.officeReferences,
    options.explicitCapabilities,
    options.explicitPacks,
    options.pluginChips,
  ];
  return !options.planContext && extras.every((list) => !list?.length);
}

function setDialogError(set: ChatSetter, threadId: string, code: string | undefined): void {
  set((state) => {
    const tab = state.subagentTabs[threadId];
    if (!tab || tab.dialogError === code) return {};
    return { subagentTabs: { ...state.subagentTabs, [threadId]: { ...tab, dialogError: code } } };
  });
}

/**
 * 把标签页输入框里的一条消息发给子代理；返回 `true` 表示已被子代理接收。
 * 插话与续聊的用户段由随后的 worker_state.steer / worker_spawned 写进子线程，这里不本地插段，
 * 免得接收失败时留下一条没送到的消息。
 */
export async function sendToSubagent(
  meta: SubagentTabMeta,
  text: string,
  set: ChatSetter,
): Promise<boolean> {
  const mode = subagentDialogMode(meta);
  if (!mode || !meta.workerId) return false;
  const command = mode === "steer" ? CMD.AGENT_WORKERS_STEER : CMD.AGENT_WORKERS_MESSAGE;
  let result: DialogResult | null;
  try {
    result = (await invokeCmd(command, {
      threadId: meta.parentThreadId,
      workerId: meta.workerId,
      message: text,
    })) as unknown as DialogResult | null;
  } catch (error) {
    logger.warn(`[subagent-dialog] ${mode} failed thread=${meta.threadId}`, error);
    setDialogError(set, meta.threadId, SUBAGENT_DIALOG_SEND_FAILED);
    return false;
  }
  if (!result?.ok) {
    const code = result?.error?.code || SUBAGENT_DIALOG_SEND_FAILED;
    logger.warn(`[subagent-dialog] ${mode} rejected thread=${meta.threadId} code=${code}`);
    setDialogError(set, meta.threadId, code);
    return false;
  }
  // 续聊已取走实例：在 worker_spawned 回来之前先按运行中显示，免得再发一次撞上 not_idle。
  set((state) => {
    const tab = state.subagentTabs[meta.threadId];
    if (!tab) return {};
    // 新一轮的帧已先到（workerId 已换）时以它为准。
    const optimistic = mode === "message" && tab.workerId === meta.workerId;
    // 新 worker 的编号要等 worker_spawned 才知道，在那之前不接受插话（发给旧编号只会 not_running）。
    const pending = optimistic ? { phase: "running" as const, steerable: false } : {};
    return {
      subagentTabs: {
        ...state.subagentTabs,
        [meta.threadId]: { ...tab, ...pending, dialogError: undefined },
      },
    };
  });
  // 续聊的一轮在后台跑、过程事件进缓冲：确保主对话的后台轮询在拉。
  notifyTerminalBackgroundStart(meta.parentThreadId);
  return true;
}
