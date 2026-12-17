/**
 * 发送链路上「插件来源轮次」（`SendMessageOptions.pluginOrigin`，Q459 契约 §3.1 规则 1、§6）的
 * 分支点。没带来源时每个函数都退回原来的行为，`sendActions` 只在这几处换成调用。
 *
 * 带来源时这一轮固定按 Agent Lite 发：
 * - 档位换成 Lite（`toWireChatMode` 据此给出 harness=false、非任务；专注的 `focus` 只在专注档
 *   才取，所以也不会被消费）；
 * - sidecar 对插件来源轮次拒收的字段一律不带（契约 §6 补充）：Harness 续跑、压缩续跑、主动
 *   压缩、系统来源、无人值守三项、办公室团队点名、@ 同事名单；方案上下文也不带（带上等于插件替用户确认了
 *   方案，sidecar 会跳过入口闸）。这些字段都只来自调用方传入的发送参数
 *   （宿主只在带 `schedule_run_id` 时补 `unattended`、只在带 `team` 时解析团队），这里清掉即可；
 * - 不提交对话上暂存的切档、不消费也不清除挂起的模式边界（请求用 Lite 的 `mode_signature`、
 *   不带 `mode_boundary`），对话的 UI 档位（`modeByThread`）不动；
 * - 插件指定的模型只管这一轮（契约 §3.1），不钉成对话的模型，见 {@link firstPin}。
 */
import { PLUGIN_ORIGIN_CHAT_MODE } from "../../entities/chat/pluginOrigin";
import type {
  PendingCacheBoundary,
  SendMessageOptions,
  UiChatMode,
  UnattendedTurn,
} from "../../entities/chat/types";
import { unattendedTurnOf } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { resolveThreadModelKey, useModelStore } from "../modelStore";

/** 首次发送时钉到对话上的模型与思考开关（`ensureThreadPinned` 的快照）。 */
export interface ThreadPinSnapshot {
  modelKey: string;
  enableThinking: boolean;
}

/** 插件来源轮次的发送参数：固定 Lite，清掉 sidecar 会拒收的字段；没带来源时原样返回。 */
export function liteOptions(options: SendMessageOptions): SendMessageOptions {
  if (!options.pluginOrigin) return options;
  return {
    ...options,
    chatMode: PLUGIN_ORIGIN_CHAT_MODE,
    harnessResume: undefined,
    resume: false,
    compactOnly: false,
    systemOrigin: undefined,
    unattended: undefined,
    unattendedProfile: undefined,
    scheduleRunId: undefined,
    team: undefined,
    mentionColleagues: undefined,
    planContext: undefined,
  };
}

/**
 * 返回首发要钉的快照：带插件来源时是对话本来会用的模型和用户默认思考开关，否则是调用方传入的值。
 * 「本来会用的模型」即不传模型时 `resolveThreadModelKey` 按对话解析出的那个（未钉过就是用户
 * 当前默认模型）；插件指定的模型只发给这一轮（契约 §3.1）。对话已有记录时
 * `ensureThreadPinned` 本就不动。
 */
export function firstPin(
  options: Pick<SendMessageOptions, "pluginOrigin">,
  threadId: string,
  modelKey: string,
  enableThinking: boolean,
): ThreadPinSnapshot {
  if (!options.pluginOrigin) return { modelKey, enableThinking };
  const models = useModelStore.getState();
  return {
    modelKey: resolveThreadModelKey(models, threadId).trim(),
    enableThinking: models.enableThinking,
  };
}

/** 发送前是否要落地对话上暂存的切档；插件来源轮次一律不提交。 */
export function stagedModeDue(
  state: Pick<ChatState, "stagedModeByThread" | "modeByThread">,
  threadId: string,
  chatMode: UiChatMode,
  options: Pick<SendMessageOptions, "pluginOrigin">,
): boolean {
  if (options.pluginOrigin) return false;
  const staged = Boolean(state.stagedModeByThread?.[threadId]);
  return staged && chatMode === state.modeByThread[threadId];
}

/** 本轮要携带的挂起模式边界；插件来源轮次不消费（留给用户自己的下一轮）。 */
export function boundaryOf(
  state: Pick<ChatState, "pendingModeBoundaryByThread">,
  threadId: string,
  options: Pick<SendMessageOptions, "pluginOrigin">,
): PendingCacheBoundary | undefined {
  if (options.pluginOrigin) return undefined;
  return state.pendingModeBoundaryByThread?.[threadId];
}

/**
 * 下发消息里描述「这一轮从哪来、替谁跑」的字段：办公室团队点名（可为 undefined）、@ 同事名单
 * （有才写键）、无人值守三项（缺省不写键）、插件来源（有才写键）。插件来源轮次先经
 * {@link liteOptions} 清掉前三类。
 */
export function turnContext(
  options: SendMessageOptions,
): UnattendedTurn & Pick<SendMessageOptions, "team" | "mentionColleagues" | "pluginOrigin"> {
  const source = liteOptions(options);
  const mentions = source.mentionColleagues?.length
    ? { mentionColleagues: source.mentionColleagues }
    : {};
  const context = { team: source.team, ...mentions, ...unattendedTurnOf(source) };
  return source.pluginOrigin ? { ...context, pluginOrigin: source.pluginOrigin } : context;
}
