/**
 * 问题导航每一行的来源：普通提问 / 其他对话来信 / 后台子代理结论 / 其它系统轮。
 *
 * Host 的用户消息索引（`thread_user_messages_list`）按完整用户段分类后随 `origin` 下发，
 * 前端优先用它；旧 Host 或尚未落库的本地轮次没有该字段时，回退到前端已加载段的 metadata，
 * 再退到正文开头的送达标记（子代理结论的 metadata 只有 `systemOrigin`，旧数据连它也没有）。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { toPeerMessages } from "../../peer-inbox/peerMessages";
import { SYSTEM_ORIGIN_PEER_MESSAGE } from "../../peer-inbox/constants";
import {
  SYSTEM_ORIGIN_SUBAGENT_RESULTS,
  firstWakeWorkerId,
  isSubagentWakeText,
  parseSubagentWake,
} from "../../background-subagents/subagentWakeText";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../system-turn/constants";
import { isPeerUserSegment } from "./peerQuestions";

/** 与 Host `thread_user_source::SOURCE_*` 同值；其它系统轮原样取 `systemOrigin`。 */
export const QUESTION_SOURCE = {
  USER: "user",
  PEER: "peer",
  SUBAGENT: "subagent",
} as const;

/**
 * 后台等待任务在送达正文里的段名（`### 名称「…`）。它们不是子代理，没有子代理标签可开；
 * 与 sidecar `terminal_background.TERMINAL_JOB_NAME`、`cicd_constants.CICD_JOB_NAME`、
 * `sleep_constants.SLEEP_JOB_NAME` 同值。
 */
export const TERMINAL_WAKE_ENTRY_NAME = "terminal";
export const CICD_WAKE_ENTRY_NAME = "cicd";
export const SLEEP_WAKE_ENTRY_NAME = "sleep";
const BACKGROUND_TASK_ENTRY_NAMES: ReadonlySet<string> = new Set([
  TERMINAL_WAKE_ENTRY_NAME,
  CICD_WAKE_ENTRY_NAME,
  SLEEP_WAKE_ENTRY_NAME,
]);

/** 段名是终端 / CI 后台等待（不是子代理）。 */
export function isBackgroundTaskEntry(workerName: string | undefined): boolean {
  return workerName !== undefined && BACKGROUND_TASK_ENTRY_NAMES.has(workerName);
}

export interface QuestionSourceInfo {
  source?: string;
  peerFromThreadId?: string;
  peerFromTitle?: string;
  /** 来信的发信时间；子代理结论取该轮落库时间。 */
  sourceAt?: number;
  workerId?: string;
  /** 子代理类型（researcher / operator 等；终端等待为 `terminal`）。 */
  workerName?: string;
  /** 子代理任务短标题。 */
  workerTitle?: string;
  /** 旧字段：来信轮。新代码看 `source`。 */
  fromPeer?: boolean;
}

export const QUESTION_SOURCE_KEYS = [
  "source",
  "peerFromThreadId",
  "peerFromTitle",
  "sourceAt",
  "workerId",
  "workerName",
  "workerTitle",
  "fromPeer",
] as const satisfies ReadonlyArray<keyof QuestionSourceInfo>;

/** 只有这类段可能带来源（其它段 `sourceFromSegment` 直接返回 null）。 */
export const USER_SEG_TYPE = "user";
/** 来信正文常以「【栏目】」开头，导航摘要里去掉。 */
const LEADING_BRACKET_TAG = /^【[^】]*】\s*/;
/** 送达正文首行是系统说明，摘要从第一个任务段的正文开始。 */
const FIRST_LINE = /^[^\n]*\n?/;

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 只保留有值的字段，便于展开合并与逐字段比较。 */
function compact(info: QuestionSourceInfo): QuestionSourceInfo {
  const out: QuestionSourceInfo = {};
  for (const key of QUESTION_SOURCE_KEYS) {
    if (info[key] !== undefined) Object.assign(out, { [key]: info[key] });
  }
  return out;
}

/** 解析 Host 索引条目上的 `origin`；缺省或形状不对时返回空对象。 */
export function parseHostOrigin(value: unknown): QuestionSourceInfo {
  if (!value || typeof value !== "object") return {};
  const record = value as Record<string, unknown>;
  return compact({
    source: str(record.source),
    peerFromThreadId: str(record.peerFromThreadId),
    peerFromTitle: str(record.peerFromTitle),
    sourceAt: num(record.sourceAt),
    workerId: str(record.workerId),
    workerName: str(record.workerName),
    workerTitle: str(record.workerTitle),
  });
}

/** 按正文与 `systemOrigin` 判断（本地轮次 / 没有 metadata 时的兜底）。 */
export function sourceFromText(
  text: string | undefined,
  systemOrigin: string | undefined,
): QuestionSourceInfo {
  if (systemOrigin === SYSTEM_ORIGIN_PEER_MESSAGE) return { source: QUESTION_SOURCE.PEER };
  if (systemOrigin === SYSTEM_ORIGIN_SUBAGENT_RESULTS || isSubagentWakeText(text)) {
    const entry = text ? parseSubagentWake(text)[0] : undefined;
    return compact({
      source: QUESTION_SOURCE.SUBAGENT,
      workerId: text ? firstWakeWorkerId(text) : undefined,
      workerName: str(entry?.name),
      workerTitle: str(entry?.title),
    });
  }
  return systemOrigin ? { source: systemOrigin } : {};
}

/** 已加载的用户段 → 来源；普通用户段返回 `null`（不覆盖任何东西）。 */
export function sourceFromSegment(segment: ChatSegment): QuestionSourceInfo | null {
  if (segment.segType !== USER_SEG_TYPE) return null;
  const metadata = segment.metadata;
  if (isPeerUserSegment(segment)) {
    const letter = toPeerMessages(metadata?.peerMessages)[0];
    return compact({
      source: QUESTION_SOURCE.PEER,
      peerFromThreadId: str(letter?.from_thread_id),
      peerFromTitle: str(letter?.from_title),
      sourceAt: num(letter?.created_at_ms) ?? num(segment.createdAt),
    });
  }
  const info = sourceFromText(segment.content, str(metadata?.systemOrigin));
  if (!info.source) return null;
  return info.source === QUESTION_SOURCE.SUBAGENT
    ? { ...info, sourceAt: num(segment.createdAt) }
    : info;
}

/** 各段列表里非普通用户段的来源，按 turnId 索引（同一轮取第一段）。 */
export function collectQuestionSources(
  ...lists: Array<ChatSegment[] | undefined>
): Map<string, QuestionSourceInfo> {
  const out = new Map<string, QuestionSourceInfo>();
  for (const list of lists) {
    for (const segment of list ?? []) {
      if (out.has(segment.turnId)) continue;
      const info = sourceFromSegment(segment);
      if (info) out.set(segment.turnId, info);
    }
  }
  return out;
}

/** 合并：靠前的参数优先，只用后面的补齐缺失字段。 */
export function mergeSources(...infos: Array<QuestionSourceInfo | undefined>): QuestionSourceInfo {
  const out: QuestionSourceInfo = {};
  for (const info of infos) {
    if (!info) continue;
    // 来源类型已定且与后者不同时，后者的细节字段不属于这一轮。
    if (out.source && info.source && out.source !== info.source) continue;
    for (const key of QUESTION_SOURCE_KEYS) {
      if (out[key] === undefined && info[key] !== undefined) {
        Object.assign(out, { [key]: info[key] });
      }
    }
  }
  return out;
}

export function isPeerQuestion(info: QuestionSourceInfo): boolean {
  return info.source === QUESTION_SOURCE.PEER || Boolean(info.fromPeer);
}

export function isSubagentQuestion(info: QuestionSourceInfo): boolean {
  return info.source === QUESTION_SOURCE.SUBAGENT;
}

/**
 * 其它系统轮（定时、问题已回答、插件继续等）：`source` 是原样的 `systemOrigin`，既不是普通提问
 * 也不是来信 / 子代理结论。
 */
export function isSystemSourceQuestion(info: QuestionSourceInfo): boolean {
  const { source } = info;
  if (!source || isPeerQuestion(info)) return false;
  return (
    source !== QUESTION_SOURCE.USER &&
    source !== QUESTION_SOURCE.PEER &&
    source !== QUESTION_SOURCE.SUBAGENT
  );
}

export function isScheduleQuestion(info: QuestionSourceInfo): boolean {
  return info.source === SYSTEM_ORIGIN_SCHEDULED_TASK;
}

export function sameSource(a: QuestionSourceInfo, b: QuestionSourceInfo): boolean {
  return QUESTION_SOURCE_KEYS.every((key) => a[key] === b[key]);
}

/**
 * 导航摘要用的正文：子代理结论取第一个任务段的正文（解析不了时去掉首行说明），
 * 来信去掉开头的「【栏目】」。其余原样。
 */
export function sourceDisplayText(raw: string, info: QuestionSourceInfo): string {
  if (isSubagentQuestion(info)) {
    const entry = parseSubagentWake(raw)[0];
    return entry ? entry.body : raw.replace(FIRST_LINE, "");
  }
  if (isPeerQuestion(info)) return raw.replace(LEADING_BRACKET_TAG, "");
  return raw;
}
