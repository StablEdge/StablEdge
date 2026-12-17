/**
 * 「N 件待确认」提醒条与上一条 / 下一条导航的数据口径（统一卡片方案 S5）。两种来源，产出同一种结构：
 *
 * - 主对话：读宿主问题表（含从对话的卡片镜像和普通问题），与待确定面板、左栏角标同一口径。
 * - 其余对话（含从对话，不含子代理线程）：直接从本对话已加载的消息段里找还在等的确认卡和提问卡，
 *   不经宿主表，所以不涉及 schema 和 sidecar。
 *
 * 「还在不在等」走 S0 的统一状态表（`toDecisionStatus` / `isDecisionWaiting`）。
 * 卡片的标题和摘要优先取 DecisionCard 注册表（由调用方注入 `DecisionSegmentResolver`：S3 起提问家族，
 * 12-01 起审批家族也走注册表，摘要取结构化字段、与卡头同一句）；注入方认不出的段
 * （普通选项提问、缺字段的旧段、未注入解析器的调用方）由本文件的适配层 `describeDecisionSegment`
 * 按段的 metadata 兜底，与待确定面板镜像行同一套文案键。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { findSegmentById } from "../../../entities/chat/segmentLookup";
import type { KnownThreadQuestion } from "../master-slave/question/questionApi";
import { isMirrorQuestion } from "../../../platform/threadQuestionCommands";
import { mirrorSummary, mirrorTitleKey } from "../master-slave/question/mirrorModel";
import {
  MIRROR_CARD_TITLE_I18N,
  MIRROR_CONFIRM_TITLE_FALLBACK_I18N,
  MIRROR_CONFIRM_TITLE_I18N,
  MIRROR_META,
  MIRROR_SEG,
} from "../master-slave/question/mirrorConstants";
import { QUESTION_NO_PREFIX, QUESTION_STATUS } from "../master-slave/question/constants";
import { isDecisionWaiting, toDecisionStatus } from "./decisionStatus";
import { approvalCategory, isApprovalPastDeadline, type TimeoutSettings } from "./approvalOverdue";

/** 卡头标题：多数是文案键；普通问题没有固定标题，直接用编号。 */
export type DecisionLabel = { kind: "key"; key: string } | { kind: "text"; text: string };

/** 点「上一条 / 下一条」时去哪里。 */
export type PendingDecisionTarget =
  /** 本对话消息流里的卡：按段 id 定位并高亮。 */
  | { kind: "segment"; threadId: string; segmentId: string }
  /** 表里的卡片镜像：切到卡片所在对话再定位原卡。 */
  | { kind: "mirror"; question: KnownThreadQuestion }
  /** 表里的普通问题：有提问卡就定位提问卡，没有就打开待确定并定位到这一题。 */
  | { kind: "question"; masterId: string; question: KnownThreadQuestion };

export interface PendingDecision {
  id: string;
  label: DecisionLabel;
  /** 一句话摘要（命令、路径、问题原文……），可以为空。 */
  summary: string;
  /** 排序键：表里按创建时间，消息段按 seqNo；都是越早越靠前。 */
  order: number;
  target: PendingDecisionTarget;
}

/** 消息段 metadata 里与「还在不在等」有关的字段。 */
const SEGMENT_META = {
  ANSWER: "answer",
  ANSWER_EXPIRED: "answerExpired",
  ANSWER_FORWARDED: "answerForwarded",
  QUESTION: "question",
  QUESTIONS: "questions",
  TOOL_NAME: "toolName",
  TOOL_INPUT: "toolInput",
} as const;
/** 确认卡缺 status 时按等待中处理（与 `toolPermissionPart` 的兜底一致）；缺失不能交给
 *  `toDecisionStatus`，它会把空值当成「已取消」。 */
const PERMISSION_STATUS_FALLBACK = "pending";

/** 提问卡按首题 input_kind 取标题（插件接入卡 11-22 起也在镜像表里，同一份字典）。 */
const ASK_TITLE_I18N: Readonly<Record<string, string>> = MIRROR_CARD_TITLE_I18N;
const ASK_TITLE_FALLBACK_I18N = "question.title";

/** 兜底时确认卡摘要依次取这些入参字段：命令、操作名、路径、名称（正常走注册表）。 */
const PERMISSION_SUMMARY_FIELDS = ["command", "action_name", "path", "file_path", "name"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 摘要只占一行：折叠换行与连续空白。 */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * 这一段是不是一张还在等用户的卡；标着等待但已过截止时间的确认卡不算。
 * `settings`：卡片限时设置（缺省取 store 当前值），订阅它的调用方在设置变化后重算。
 */
export function isWaitingDecisionSegment(
  segment: ChatSegment,
  now: number = Date.now(),
  settings?: TimeoutSettings,
): boolean {
  // 长对话里绝大多数段不是卡：先按类型排除，不为缺省 metadata 分配对象。
  if (segment.segType !== MIRROR_SEG.PERMISSION && segment.segType !== MIRROR_SEG.ASK) return false;
  const meta = segment.metadata ?? {};
  if (segment.segType === MIRROR_SEG.PERMISSION) {
    const raw = meta[MIRROR_META.STATUS];
    return (
      isDecisionWaiting(
        toDecisionStatus(typeof raw === "string" ? raw : PERMISSION_STATUS_FALLBACK),
      ) && !isApprovalPastDeadline(segment, approvalCategory(meta), now, settings)
    );
  }
  if (segment.segType === MIRROR_SEG.ASK) {
    return (
      !meta[SEGMENT_META.ANSWER] &&
      meta[SEGMENT_META.ANSWER_EXPIRED] !== true &&
      meta[SEGMENT_META.ANSWER_FORWARDED] !== true
    );
  }
  return false;
}

function permissionSummary(input: Record<string, unknown>): string {
  for (const field of PERMISSION_SUMMARY_FIELDS) {
    const value = oneLine(text(input[field]));
    if (value) return value;
  }
  return "";
}

/** 一张卡在提醒条上怎么说：卡头标题、一句话摘要、能不能进上一条 / 下一条。 */
export interface DecisionSegmentInfo {
  titleKey: string;
  summary: string;
  navigable: boolean;
}

/**
 * 从卡片注册表取卡的说法；认不出（没登记的卡）返回 null，落回本文件的适配层。
 * 注册表在 components 层，由调用方注入，免得 decision-card 反过来依赖各家族的卡片组件。
 */
export type DecisionSegmentResolver = (segment: ChatSegment) => DecisionSegmentInfo | null;

/** 卡片段的标题文案键与摘要（适配层：注册表里没有的卡走这里）。 */
export function describeDecisionSegment(segment: ChatSegment): {
  titleKey: string;
  summary: string;
} {
  const meta = segment.metadata ?? {};
  if (segment.segType === MIRROR_SEG.PERMISSION) {
    const input = meta[SEGMENT_META.TOOL_INPUT];
    return {
      titleKey:
        MIRROR_CONFIRM_TITLE_I18N[text(meta[SEGMENT_META.TOOL_NAME])] ??
        MIRROR_CONFIRM_TITLE_FALLBACK_I18N,
      summary: isRecord(input) ? permissionSummary(input) : "",
    };
  }
  const specs = meta[SEGMENT_META.QUESTIONS];
  const first = Array.isArray(specs) && isRecord(specs[0]) ? specs[0] : null;
  return {
    titleKey: ASK_TITLE_I18N[text(first?.inputKind)] ?? ASK_TITLE_FALLBACK_I18N,
    summary: oneLine(text(first?.question) || text(meta[SEGMENT_META.QUESTION])),
  };
}

/**
 * 普通对话：已加载的消息段里还在等的卡，按 seqNo 排。同一段在实时流与历史页里各有一份时，
 * 以先出现的那份为准（调用方把最新的实时流放前面，卡处理完后历史页里的旧状态不再算数）。
 * 标题和摘要优先取注册表（`resolve`），注册表声明不可导航的卡不进提醒条。
 */
export function segmentDecisions(
  segments: readonly ChatSegment[],
  resolve?: DecisionSegmentResolver,
): PendingDecision[] {
  const seen = new Set<string>();
  const result: PendingDecision[] = [];
  for (const segment of segments) {
    if (seen.has(segment.id)) continue;
    seen.add(segment.id);
    if (!isWaitingDecisionSegment(segment)) continue;
    const decision = toSegmentDecision(segment, resolve);
    if (decision) result.push(decision);
  }
  return result.sort((a, b) => a.order - b.order);
}

/**
 * 提问卡还有没有可答的内容。崩溃重启后可能只剩一个空壳（没有题目），这种不计数、不导航。
 */
export function hasAskContent(segment: ChatSegment): boolean {
  const meta = segment.metadata ?? {};
  const specs = meta[SEGMENT_META.QUESTIONS];
  if (Array.isArray(specs) && specs.some(isRecord)) return true;
  return oneLine(text(meta[SEGMENT_META.QUESTION])).length > 0;
}

function toSegmentDecision(
  segment: ChatSegment,
  resolve: DecisionSegmentResolver | undefined,
): PendingDecision | null {
  if (segment.segType === MIRROR_SEG.ASK && !hasAskContent(segment)) return null;
  const registered = resolve?.(segment) ?? null;
  if (registered && !registered.navigable) return null;
  const { titleKey, summary } = registered ?? describeDecisionSegment(segment);
  return {
    id: segment.id,
    label: { kind: "key", key: titleKey },
    summary,
    order: segment.seqNo,
    target: { kind: "segment", threadId: segment.threadId, segmentId: segment.id },
  };
}

/**
 * 与 `segmentDecisions([...live, ...paged])` 同口径，但不拼整条数组、不把每段 id 放进 Set：
 * 流式输出时实时段每次写入都换引用，长对话上十万段，那样做每次都要拷贝加建表。
 * 只有等待中的卡才进结果；历史页里的卡若实时段里也有同 id 的段，以实时段为准。
 * （实时段内部出现重复 id 时按第一张等待中的卡计，重复 id 本身是异常数据。）
 */
export function threadSegmentDecisions(
  live: readonly ChatSegment[],
  paged: readonly ChatSegment[],
  resolve?: DecisionSegmentResolver,
  settings?: TimeoutSettings,
): PendingDecision[] {
  const now = Date.now();
  const isWaiting = (segment: ChatSegment) => isWaitingDecisionSegment(segment, now, settings);
  const seen = new Set<string>();
  const result: PendingDecision[] = [];
  const take = (segment: ChatSegment) => {
    seen.add(segment.id);
    const decision = toSegmentDecision(segment, resolve);
    if (decision) result.push(decision);
  };
  for (const segment of live) {
    if (isWaiting(segment) && !seen.has(segment.id)) take(segment);
  }
  for (const segment of paged) {
    if (!isWaiting(segment) || seen.has(segment.id)) continue;
    if (findSegmentById(live, segment.id)) continue;
    take(segment);
  }
  return result.sort((a, b) => a.order - b.order);
}

/** 主对话：表里待处理的条目，按创建时间排。镜像用卡片标题，普通问题用编号加问题标题。 */
export function questionDecisions(
  masterId: string,
  questions: readonly KnownThreadQuestion[],
): PendingDecision[] {
  const result: PendingDecision[] = [];
  for (const question of questions) {
    if (question.status !== QUESTION_STATUS.PENDING) continue;
    const mirror = isMirrorQuestion(question);
    result.push({
      id: question.id,
      label: mirror
        ? { kind: "key", key: mirrorTitleKey(question) }
        : { kind: "text", text: `${QUESTION_NO_PREFIX}${question.no}` },
      summary: oneLine(mirror ? mirrorSummary(question) : question.title),
      order: question.created_at_ms,
      target: mirror ? { kind: "mirror", question } : { kind: "question", masterId, question },
    });
  }
  return result.sort((a, b) => a.order - b.order);
}
