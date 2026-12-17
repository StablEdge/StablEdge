/**
 * 对话明细分批加载的窗口投影一侧（.scratch-review/phone-1209/A-对话明细分批加载-数据结构稿.md §4）：
 * - 分页打开（`conversation.open{paged:true}`）的设备不收整窗，只收 `conversation.turn`：最后一轮
 *   整轮替换，新一轮的第一帧带目录条目 `outline_item`；更早的轮次由手机按页向宿主要（宿主读库）。
 * - 旧手机（不带 `paged`）照旧收 `conversation.messages`，窗口改为最近 `LEGACY_WINDOW_TURNS` 轮。
 *
 * 「轮」的口径同桌面右侧问题导航：从一个用户段（`segType`/`role` 为 user，含系统轮、来信、子代理
 * 结论）到下一个用户段之前；第一个用户段之前的段归第 0 轮（`source: system`）。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { questionPreview } from "../../components/Chat/questionNavModel";
import {
  questionNavLabelParts,
  type QuestionAttachmentKind,
} from "../chat/question-nav/questionNavLabel";
import {
  isPeerQuestion,
  isSubagentQuestion,
  sourceFromSegment,
  type QuestionSourceInfo,
} from "../chat/question-nav/questionSource";
import { viewersOf } from "./bridgeThinking";
import { messageWindow, type MobileMessage } from "./snapshot";

/** 旧手机兜底窗口：最近几轮。 */
export const LEGACY_WINDOW_TURNS = 6;
/** 目录条目标题的上限（字）。 */
export const OUTLINE_TITLE_CHARS = 120;
/** 段上记的「自动选模型」不是具体模型，不算模型切换（同 renderTurns）。 */
const AUTO_MODEL_KEY = "auto";
const USER_ROLE = "user";
const USER_SEG_TYPE = "user";
/** 子代理名字的拼法同桌面导航（`QuestionSourceRow`）：「类型 · 任务标题」。 */
const SOURCE_NAME_JOINER = " · ";

export const OUTLINE_SOURCE = {
  USER: "user",
  PEER: "peer",
  SUBAGENT: "subagent",
  SYSTEM: "system",
} as const;
export type OutlineSource = (typeof OUTLINE_SOURCE)[keyof typeof OUTLINE_SOURCE];

/** 目录一条（§3.1）= 一轮的起点。 */
export type MobileOutlineItem = {
  id: string;
  seq: number;
  at: number;
  title: string;
  source: OutlineSource;
  source_name?: string;
  attachment?: QuestionAttachmentKind;
  model_key?: string;
};

/** 正文一轮（§3.2）；`messages[0]` 是用户段本身。 */
export type MobileTurn = {
  id: string;
  seq: number;
  at: number;
  messages: MobileMessage[];
  running?: true;
  truncated?: true;
};

export type TurnFrameBody = {
  conversation_id: string;
  turn: MobileTurn;
  outline_item?: MobileOutlineItem;
};

export type TurnFrame = { deviceId: string; body: TurnFrameBody };

const isTurnHead = (segment: ChatSegment): boolean =>
  segment.segType === USER_SEG_TYPE || segment.role === USER_ROLE;

/** 每一轮起点的下标：同一 turnId 连着的几个用户段算同一轮，取第一段。 */
export function turnStarts(segments: readonly ChatSegment[]): number[] {
  const starts: number[] = [];
  segments.forEach((segment, index) => {
    if (!isTurnHead(segment)) return;
    const previous = segments[index - 1];
    if (previous && isTurnHead(previous) && previous.turnId === segment.turnId) return;
    starts.push(index);
  });
  return starts;
}

/** 最后一轮的起点下标；没有用户段时整段都是第 0 轮，返回 0。 */
function lastTurnStart(segments: readonly ChatSegment[]): number {
  let index = segments.length - 1;
  while (index >= 0 && !isTurnHead(segments[index])) index -= 1;
  if (index < 0) return 0;
  while (
    index > 0 &&
    isTurnHead(segments[index - 1]) &&
    segments[index - 1].turnId === segments[index].turnId
  ) {
    index -= 1;
  }
  return index;
}

/**
 * 旧手机的 `conversation.messages`：只取最近 `LEGACY_WINDOW_TURNS` 轮再按条数 / 字节预算裁。
 * 前面还有轮次就 `more` 为真；`messageWindow` 从最新往前收，最后一条总在窗口里。
 */
export function recentTurnsWindow(segments: readonly ChatSegment[] | undefined): {
  messages: MobileMessage[];
  more: boolean;
} {
  if (!segments) return { messages: [], more: false };
  const starts = turnStarts(segments);
  const cut = starts.length > LEGACY_WINDOW_TURNS ? starts[starts.length - LEGACY_WINDOW_TURNS] : 0;
  const { messages, more } = messageWindow(cut > 0 ? segments.slice(cut) : segments);
  return { messages, more: more || cut > 0 };
}

function outlineSource(info: QuestionSourceInfo): OutlineSource {
  if (isSubagentQuestion(info)) return OUTLINE_SOURCE.SUBAGENT;
  if (isPeerQuestion(info)) return OUTLINE_SOURCE.PEER;
  return info.source ? OUTLINE_SOURCE.SYSTEM : OUTLINE_SOURCE.USER;
}

function sourceName(info: QuestionSourceInfo): string {
  if (isSubagentQuestion(info)) {
    return [info.workerName, info.workerTitle].filter(Boolean).join(SOURCE_NAME_JOINER);
  }
  return isPeerQuestion(info) ? (info.peerFromTitle ?? "") : "";
}

/** 这一轮第一条带模型记录的回复所用的模型（同桌面导航的 `modelKey`）。 */
function replyModelKey(segments: readonly ChatSegment[]): string {
  for (const segment of segments) {
    if (segment.role === USER_ROLE) continue;
    const key = segment.metadata?.modelKey;
    if (typeof key === "string" && key && key !== AUTO_MODEL_KEY) return key;
  }
  return "";
}

/** 一轮的目录条目；标题与桌面问题导航同一套取材与去标记规则，再截到 `OUTLINE_TITLE_CHARS`。 */
export function outlineItemOf(turn: readonly ChatSegment[]): MobileOutlineItem | null {
  const head = turn[0];
  if (!head) return null;
  const modelKey = replyModelKey(turn);
  const base = {
    id: head.turnId,
    seq: head.seqNo,
    at: head.createdAt,
    ...(modelKey ? { model_key: modelKey } : {}),
  };
  if (!isTurnHead(head)) return { ...base, title: "", source: OUTLINE_SOURCE.SYSTEM };
  const info = sourceFromSegment(head) ?? {};
  const { text, attachment } = questionNavLabelParts(questionPreview(head.content, info));
  const name = sourceName(info);
  return {
    ...base,
    title: [...text].slice(0, OUTLINE_TITLE_CHARS).join(""),
    source: outlineSource(info),
    ...(name ? { source_name: name } : {}),
    ...(attachment ? { attachment } : {}),
  };
}

/** 最后一轮（§3.2）连同它的目录条目；没有段时为 null。 */
export function lastTurnOf(
  segments: readonly ChatSegment[] | undefined,
  running: boolean,
): { turn: MobileTurn; outline: MobileOutlineItem } | null {
  if (!segments || segments.length === 0) return null;
  const part = segments.slice(lastTurnStart(segments));
  const outline = outlineItemOf(part);
  if (!outline) return null;
  const { messages, more } = messageWindow(part);
  const turn: MobileTurn = {
    id: outline.id,
    seq: outline.seq,
    at: outline.at,
    messages,
    ...(running ? { running: true as const } : {}),
    ...(more ? { truncated: true as const } : {}),
  };
  return { turn, outline };
}

// ── 分页打开的设备 ─────────────────────────────────────────────

/**
 * 设备 → 以分页模式打开着的对话。`turnId` 是这台手里已有目录条目的最后一轮：之后推的
 * 最后一轮换了 id 就是新一轮，带上 `outline_item`。打开时段还没载入（不再整条读进 WebView）
 * 记为空串，此时只有打开之后才开始的轮次算新一轮，免得把旧的最后一轮再塞进目录。
 */
type PagedView = { threadId: string; turnId: string; openedAt: number };

const pagedViews = new Map<string, PagedView>();

/** `conversation.open`：带 `paged` 记下（重复打开只刷新），不带就清掉这台的分页记录。 */
export function markOpened(
  deviceId: string,
  threadId: string,
  paged: boolean,
  segments: readonly ChatSegment[] | undefined,
  now = Date.now(),
): void {
  if (!paged) {
    pagedViews.delete(deviceId);
    return;
  }
  const turnId = segments && segments.length > 0 ? segments[lastTurnStart(segments)].turnId : "";
  pagedViews.set(deviceId, { threadId, turnId, openedAt: now });
}

/** `conversation.close`：关的就是分页打开的那条时清掉。 */
export function closePaged(deviceId: string, threadId: string): void {
  if (pagedViews.get(deviceId)?.threadId === threadId) pagedViews.delete(deviceId);
}

export function isPagedView(deviceId: string, threadId: string): boolean {
  return pagedViews.get(deviceId)?.threadId === threadId;
}

/** 打开着这条对话的旧手机（非分页）：`conversation.messages` 只推给它们。 */
export function legacyViewers(threadId: string, online: ReadonlySet<string>): string[] {
  return viewersOf(threadId, online).filter((deviceId) => !isPagedView(deviceId, threadId));
}

/**
 * 给分页打开着这条对话的每台设备各一帧 `conversation.turn`（不含 `cursor`，由桥盖号）；
 * 在跑带 `running`，停下的那一帧不带。没有这样的设备或没有段时返回空表。
 */
export function turnFrames(
  threadId: string,
  segments: readonly ChatSegment[] | undefined,
  running: boolean,
  online: ReadonlySet<string>,
): TurnFrame[] {
  const devices = viewersOf(threadId, online).filter((id) => isPagedView(id, threadId));
  if (devices.length === 0) return [];
  const last = lastTurnOf(segments, running);
  if (!last) return [];
  const frames: TurnFrame[] = [];
  for (const deviceId of devices) {
    const view = pagedViews.get(deviceId);
    if (!view) continue;
    const fresh =
      view.turnId !== last.turn.id && (view.turnId !== "" || last.turn.at >= view.openedAt);
    view.turnId = last.turn.id;
    const body: TurnFrameBody = { conversation_id: threadId, turn: last.turn };
    if (fresh) body.outline_item = last.outline;
    frames.push({ deviceId, body });
  }
  return frames;
}

export function resetTurnsForTest(): void {
  pagedViews.clear();
}
