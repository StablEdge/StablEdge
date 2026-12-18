/**
 * 系统生成的用户轮（来信、后台子代理结论 / 提问送达、其它 `systemOrigin`、只带 definition
 * 没有正文的轮次）的渲染投影。落库格式不变：仍是一条 `user` 段，正文是展示用原文，
 * `metadata.systemOrigin` / `peerMessages` 标明来源；这里只决定界面上画成系统提示行而不是用户气泡。
 */
import type { RenderTurn } from "../../../entities/chat/types";
import { QUESTION_ANSWER_SYSTEM_ORIGIN } from "../../../platform/threadQuestionCommands";
import { SYSTEM_ORIGIN_PEER_MESSAGE } from "../../peer-inbox/constants";
import { SYSTEM_ORIGIN_PLUGIN_RESUME } from "../../plugin-control/constants";
import {
  isSubagentWakeText,
  SYSTEM_ORIGIN_SUBAGENT_RESULTS,
  wakeEntryNames,
} from "../../background-subagents/subagentWakeText";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "./constants";

export const SYSTEM_TURN_SOURCE = {
  PEER: "peer",
  SUBAGENT: "subagent",
  PLUGIN: "plugin",
  QUESTION: "question",
  SCHEDULE: "schedule",
  GENERIC: "generic",
} as const;
export type SystemTurnSource = (typeof SYSTEM_TURN_SOURCE)[keyof typeof SYSTEM_TURN_SOURCE];

export interface SystemTurnView {
  source: SystemTurnSource;
  /** 子代理送达时出现的子代理名（去重、按出现顺序）；其它来源为空。 */
  names: string[];
  /** 可展开的原文；为空时只显示来源行。 */
  body: string;
}

/**
 * 是否系统轮：带 `systemOrigin`、正文以后台送达标记开头（旧数据可能没记 origin）优先；
 * 否则只有既没有正文也没有附件时（只剩 definition）才算——只发图片 / 文件的仍是用户气泡。
 */
export function isSystemTurn(
  turn: Pick<RenderTurn, "role" | "userText" | "systemOrigin" | "hasAttachments">,
): boolean {
  if (turn.role !== "user") return false;
  if (turn.systemOrigin || isSubagentWakeText(turn.userText)) return true;
  return !turn.userText?.trim() && !turn.hasAttachments;
}

/** 系统送达也占一轮，但只有本人发送才可以移走阅读窗口。插件示例卡仍是本人发送。 */
export function sendAnchorId(turn: RenderTurn | null): string | null {
  if (!turn || turn.role !== "user" || turn.midRound || turn.pluginInitiated) return null;
  return isSystemTurn(turn) ? null : turn.turnId;
}

/** 只看 `systemOrigin` 原值的来源（导航行只有 origin、没有正文时也用它）。 */
const SOURCE_BY_ORIGIN: ReadonlyMap<string, SystemTurnSource> = new Map<string, SystemTurnSource>([
  [SYSTEM_ORIGIN_PEER_MESSAGE, SYSTEM_TURN_SOURCE.PEER],
  [SYSTEM_ORIGIN_PLUGIN_RESUME, SYSTEM_TURN_SOURCE.PLUGIN],
  [SYSTEM_ORIGIN_SUBAGENT_RESULTS, SYSTEM_TURN_SOURCE.SUBAGENT],
  [QUESTION_ANSWER_SYSTEM_ORIGIN, SYSTEM_TURN_SOURCE.QUESTION],
  [SYSTEM_ORIGIN_SCHEDULED_TASK, SYSTEM_TURN_SOURCE.SCHEDULE],
]);

export function systemTurnSourceOfOrigin(origin: string | undefined): SystemTurnSource {
  return (origin ? SOURCE_BY_ORIGIN.get(origin) : undefined) ?? SYSTEM_TURN_SOURCE.GENERIC;
}

function sourceOf(turn: Pick<RenderTurn, "userText" | "systemOrigin">): SystemTurnSource {
  const byOrigin = systemTurnSourceOfOrigin(turn.systemOrigin);
  if (byOrigin !== SYSTEM_TURN_SOURCE.GENERIC) return byOrigin;
  // 旧数据可能没记 origin，只能看正文开头的送达标记。
  return isSubagentWakeText(turn.userText) ? SYSTEM_TURN_SOURCE.SUBAGENT : byOrigin;
}

/** 结构化渲染（来信条、子代理结论条）都用不上时的通用系统行投影。 */
export function systemTurnView(
  turn: Pick<RenderTurn, "userText" | "systemOrigin">,
): SystemTurnView {
  const body = turn.userText?.trim() ?? "";
  const source = sourceOf(turn);
  return {
    source,
    names: source === SYSTEM_TURN_SOURCE.SUBAGENT ? wakeEntryNames(body) : [],
    body,
  };
}
