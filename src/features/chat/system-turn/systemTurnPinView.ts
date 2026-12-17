/**
 * 系统轮吸顶精简条的投影：统一成「标签 · 来源 · 标题 +N」一行，外加展开浮层里按条列出的原文。
 * 标签是名词短语，来源是谁发的或是哪条规则，标题取内容第一行；一轮里有多条时末尾补 +N。
 * 纯计算，文案经调用方传入的 `t` 取。
 */
import type { LucideIcon } from "../../../shared/ui/icons";
import type { PeerMessageView } from "../../../generated/commands";
import type { RenderTurn } from "../../../entities/chat/types";
import { peerPreview } from "../../peer-inbox/peerMessages";
import {
  parseSubagentWake,
  wakeAnswerHeadline,
  wakeAnswerText,
  wakeEntryKey,
  type WakeEntry,
} from "../../background-subagents/subagentWakeText";
import { PIN_COUNT_SEPARATOR, PIN_NAME_JOINER } from "./constants";
import { SYSTEM_TURN_SOURCE, systemTurnView, type SystemTurnSource } from "./systemTurn";
import {
  BACKGROUND_ICON,
  BACKGROUND_KIND,
  backgroundKindOf,
  SYSTEM_PIN_LABEL_KEY,
  SYSTEM_TURN_STYLE,
  type BackgroundKind,
} from "./systemTurnStyle";
import {
  firstLine,
  questionAnswerHeads,
  SCHEDULE_UNTITLED_KEY,
  scheduledTurnParts,
} from "./systemTurnText";

export type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 浮层里的一条原文；heading 为空时不画小标题。 */
export interface SystemPinEntry {
  key: string;
  heading: string;
  body: string;
}

export interface SystemPinView {
  source: SystemTurnSource;
  icon: LucideIcon;
  iconClassName: string;
  label: string;
  /** 来源段；没有可写的来源时省略。 */
  origin?: string;
  title: string;
  /** 同一轮里除第一条外还有几条。 */
  more: number;
  /** 展开浮层的原文；为空时精简条没有「原文」按钮。 */
  entries: SystemPinEntry[];
}

export interface SystemPinInput {
  turn: Pick<RenderTurn, "turnId" | "userText" | "systemOrigin">;
  peerMessages: readonly PeerMessageView[];
  /** 用户段 `metadata.questionAnswers` 原值。 */
  questionAnswers: unknown;
  /** 原位提示条省掉的唤醒条目（`wakeEntryKey`，已在轮中送达过的同一提问），吸顶条同样省。 */
  omitKeys?: ReadonlySet<string>;
}

/** 混合送达时来源段的计数顺序：子代理在前，后台任务按种类。 */
const SUBAGENT_COUNT_KIND = "subagent";
type CountKind = typeof SUBAGENT_COUNT_KIND | BackgroundKind;
const COUNT_ORDER: readonly CountKind[] = [SUBAGENT_COUNT_KIND, ...Object.values(BACKGROUND_KIND)];

const MIXED_LABEL_KEY = "systemTurn.pin.mixed";
const BACKGROUND_LABEL_KEY = "systemTurn.pin.background";
const COUNT_KEY = "systemTurn.pin.count";
const KIND_KEY_PREFIX = "systemTurn.pin.kind.";

function bodyEntries(key: string, body: string): SystemPinEntry[] {
  return body ? [{ key, heading: "", body }] : [];
}

function base(source: SystemTurnSource, t: Translate) {
  const style = SYSTEM_TURN_STYLE[source];
  return {
    source,
    icon: style.icon,
    iconClassName: style.iconClassName,
    label: t(SYSTEM_PIN_LABEL_KEY[source]),
  };
}

function peerView(messages: readonly PeerMessageView[], t: Translate): SystemPinView {
  const [first] = messages;
  return {
    ...base(SYSTEM_TURN_SOURCE.PEER, t),
    origin: first.from_title || t("peer.untitled"),
    title: peerPreview(first.body),
    more: messages.length - 1,
    entries: messages.map((message) => ({
      key: message.id,
      heading: message.from_title || t("peer.untitled"),
      body: message.body,
    })),
  };
}

function wakeStatusLabel(entry: WakeEntry, t: Translate): string {
  return t(`worker.bg.${entry.terminal ? "terminalStatus" : "status"}.${entry.status}`);
}

function countOrigin(kinds: ReadonlyArray<BackgroundKind | null>, t: Translate): string {
  const counts = new Map<CountKind, number>();
  for (const kind of kinds) {
    const key = kind ?? SUBAGENT_COUNT_KIND;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return COUNT_ORDER.filter((kind) => counts.has(kind))
    .map((kind) => t(COUNT_KEY, { kind: t(`${KIND_KEY_PREFIX}${kind}`), n: counts.get(kind) }))
    .join(PIN_COUNT_SEPARATOR);
}

function wakeView(entries: WakeEntry[], t: Translate): SystemPinView {
  const kinds = entries.map((entry) => backgroundKindOf(entry.name));
  const firstKind = kinds[0];
  const allBackground = kinds.every((kind) => kind !== null);
  const anyBackground = kinds.some((kind) => kind !== null);
  const [first] = entries;
  const listed = entries.map((entry, index) => ({
    key: `${entry.name}-${index}`,
    heading: `${wakeStatusLabel(entry, t)}${PIN_COUNT_SEPARATOR}${entry.title}`,
    body: wakeAnswerText(entry.body),
  }));
  const common = { ...base(SYSTEM_TURN_SOURCE.SUBAGENT, t), entries: listed };
  if (allBackground && firstKind) {
    return {
      ...common,
      icon: BACKGROUND_ICON[firstKind],
      label: t(BACKGROUND_LABEL_KEY),
      origin: t(`${KIND_KEY_PREFIX}${firstKind}`),
      title: first.title,
      more: entries.length - 1,
    };
  }
  if (anyBackground) {
    return {
      ...common,
      label: t(MIXED_LABEL_KEY),
      origin: countOrigin(kinds, t),
      title: first.title,
      more: 0,
    };
  }
  return {
    ...common,
    origin: first.title,
    title: firstLine(wakeAnswerHeadline(first.body)) || wakeStatusLabel(first, t),
    more: entries.length - 1,
  };
}

/** 结构化解析都不成时：按 `systemOrigin` 定来源，标题取正文首行。 */
function fallbackView(input: SystemPinInput, t: Translate): SystemPinView {
  const view = systemTurnView(input.turn);
  const common = {
    ...base(view.source, t),
    more: 0,
    entries: bodyEntries(input.turn.turnId, view.body),
  };
  const lineOrGeneric = firstLine(view.body) || t("systemTurn.genericTitle");
  switch (view.source) {
    case SYSTEM_TURN_SOURCE.PEER:
      return { ...common, origin: t("systemTurn.peerUnknown"), title: lineOrGeneric };
    case SYSTEM_TURN_SOURCE.SUBAGENT:
      return {
        ...common,
        title: view.names.join(PIN_NAME_JOINER) || t("systemTurn.subagentUnknown"),
      };
    case SYSTEM_TURN_SOURCE.PLUGIN:
      return { ...common, title: t("systemTurn.pluginTitle") };
    case SYSTEM_TURN_SOURCE.QUESTION: {
      const heads = questionAnswerHeads(input.questionAnswers);
      if (heads.length === 0) return { ...common, title: lineOrGeneric };
      return {
        ...common,
        origin: heads[0].no,
        title: heads[0].title || lineOrGeneric,
        more: heads.length - 1,
      };
    }
    case SYSTEM_TURN_SOURCE.SCHEDULE: {
      // 与原位定时来源行同一份标题与原文（不含 `⏰` 头）。
      const parts = scheduledTurnParts(view.body);
      return {
        ...common,
        title: parts.title || t(SCHEDULE_UNTITLED_KEY),
        entries: bodyEntries(input.turn.turnId, parts.body),
      };
    }
    default:
      return { ...common, title: lineOrGeneric };
  }
}

/** 唤醒轮里原位还会画的条目；不是唤醒轮（解析不出条目）时为 null。 */
function visibleWakeEntries(input: SystemPinInput): WakeEntry[] | null {
  const entries = parseSubagentWake(input.turn.userText ?? "");
  if (entries.length === 0) return null;
  const { omitKeys } = input;
  return omitKeys ? entries.filter((entry) => !omitKeys.has(wakeEntryKey(entry))) : entries;
}

/**
 * 吸顶条整条不画：与原位 `SystemTurnNotice` 同口径，唤醒轮的条目全部已在轮中送达过、
 * 原位整条不画时，吸顶条也不画。
 */
export function isSystemPinOmitted(input: SystemPinInput): boolean {
  return input.peerMessages.length === 0 && visibleWakeEntries(input)?.length === 0;
}

/** 只省掉部分条目时，标题、+N 与浮层都按剩下的条目算。整条省略先用 `isSystemPinOmitted` 判。 */
export function systemPinView(input: SystemPinInput, t: Translate): SystemPinView {
  if (input.peerMessages.length > 0) return peerView(input.peerMessages, t);
  const entries = visibleWakeEntries(input);
  if (entries && entries.length > 0) return wakeView(entries, t);
  return fallbackView(input, t);
}
