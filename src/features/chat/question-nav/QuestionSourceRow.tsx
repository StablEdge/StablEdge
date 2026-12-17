/**
 * 问题导航里的来信行、子代理结论行与其它系统轮行（样式稿「② A · 单色」）：展开时小字摘要 +
 * 中性灰胶囊，收起时只剩刻度，来信画空心圆、子代理与其它系统轮画实心菱形；右键菜单跳到
 * 来源或这一轮（系统轮没有可打开的来源，只能跳到这一轮）。
 */
import { memo } from "react";
import { useTranslation } from "react-i18next";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { copyText } from "../../../components/Chat/messageText";
import { getLocale } from "../../../i18n";
import type { TabMenuEntry } from "../../../shared/ui/TabContextMenu";
import { useChatStore } from "../../../stores/chatStore";
import { openSubAgentTab } from "../../../stores/subAgentTabActions";
import { findWorker } from "../../background-subagents/backgroundSubagentEvents";
import { openPeerThread } from "../../peer-inbox/peerMessages";
import { systemTurnSourceOfOrigin } from "../system-turn/systemTurn";
import { SYSTEM_PIN_LABEL_KEY } from "../system-turn/systemTurnStyle";
import { isBackgroundTaskEntry, isPeerQuestion, isSystemSourceQuestion } from "./questionSource";

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
const MENU_KEY = { HEAD: "head", OPEN: "open", JUMP: "jump", COPY_ID: "copy-id" } as const;

/** 菜单首行的灰色说明（来源 · 名称 · 时间）：用置灰条目画，点了不做事。 */
function headEntry(label: string): TabMenuEntry[] {
  return [{ key: MENU_KEY.HEAD, label, disabled: true, onSelect: () => undefined }, "divider"];
}

export interface QuestionSourceRowProps {
  question: UserQuestionAnchor;
  /** 导航里的摘要（已按来源去掉送达说明 / 栏目标记）。 */
  label: string;
  active: boolean;
  idx: number;
  /**
   * 来信方对话的实时标题，导航层统一订阅后传入（useNavThreadTitles）；`undefined` 表示
   * 对话不在本窗口列表里（已删除或未同步）。子代理行不用。
   */
  liveTitle?: string;
  /** 以下回调由调用方保证引用稳定，按 idx 调用；悬停预览卡在导航外统一渲染。 */
  onJump: (idx: number) => void;
  onHover: (tipText: string, element: HTMLElement, source: boolean) => void;
  onMenu: (event: React.MouseEvent<HTMLElement>, entries: TabMenuEntry[]) => void;
}

/** 每个 locale 只建一次格式器（选项固定）：长对话里每行每次渲染都 new 一个开销可观。 */
const timeFormatters = new Map<string, Intl.DateTimeFormat>();

function timeLabel(ms: number | undefined): string {
  if (!ms) return "";
  const locale = getLocale();
  let formatter = timeFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, TIME_OPTIONS);
    timeFormatters.set(locale, formatter);
  }
  return formatter.format(new Date(ms));
}

/**
 * 只在点击时同步查一次内存里已加载的段（不发 IPC），当前对话优先；worker id 全局唯一，
 * 命中即停。找到时带上可写实例的线程 id，找不到时 `openSubAgentTab` 回退到隐藏线程。
 */
function loadedWorker(workerId: string) {
  const state = useChatStore.getState();
  const active = state.activeThreadId;
  const ids = [
    ...(active ? [active] : []),
    ...Object.keys(state.segmentsByThread ?? {}).filter((id) => id !== active),
  ];
  for (const id of ids) {
    const found =
      findWorker(state.segmentsByThread?.[id] ?? [], workerId) ??
      findWorker(state.renderPagesByThread?.[id]?.segments ?? [], workerId);
    if (found) return found;
  }
  return undefined;
}

function openSubagent(workerId: string, title: string | undefined) {
  openSubAgentTab(workerId, title, loadedWorker(workerId));
}

function subagentOpenHint(
  t: (key: string) => string,
  workerId: string | undefined,
  workerName: string | undefined,
): string | undefined {
  if (isBackgroundTaskEntry(workerName)) return t("questionNav.menu.backgroundTaskNoTab");
  return workerId ? undefined : t("questionNav.menu.subagentMissing");
}

/** 行的 `data-source` 与刻度类：只有来信画空心圆。 */
const ROW_KIND = { PEER: "peer", SUBAGENT: "subagent", SYSTEM: "system" } as const;
type RowKind = (typeof ROW_KIND)[keyof typeof ROW_KIND];
const ROW_TONE_CLASS: Record<RowKind, string> = {
  [ROW_KIND.PEER]: "is-peer",
  [ROW_KIND.SUBAGENT]: "is-subagent",
  [ROW_KIND.SYSTEM]: "is-subagent",
};

interface RowView {
  kind: RowKind;
  chip: string;
  tipHead: string;
  entries: TabMenuEntry[];
}

function usePeerView(
  question: UserQuestionAnchor,
  live: string | undefined,
  onJump: () => void,
): RowView {
  const { t } = useTranslation("chat");
  const fromId = question.peerFromThreadId;
  const name = live || question.peerFromTitle || t("peer.untitled");
  const time = timeLabel(question.sourceAt);
  const openHint = !fromId
    ? t("questionNav.menu.threadUnknown")
    : live === undefined
      ? t("questionNav.menu.threadDeleted")
      : undefined;
  const tipHead = time
    ? t("questionNav.peerTip", { name, time })
    : t("questionNav.peerTipNoTime", { name });
  return {
    kind: ROW_KIND.PEER,
    chip: t("questionNav.peerChip", { name }),
    tipHead,
    entries: [
      ...headEntry(tipHead),
      {
        key: MENU_KEY.OPEN,
        label: t("questionNav.menu.openThread", { name }),
        disabled: Boolean(openHint),
        ...(openHint ? { hint: openHint } : {}),
        onSelect: () => {
          if (fromId) void openPeerThread(fromId);
        },
      },
      { key: MENU_KEY.JUMP, label: t("questionNav.menu.jump"), onSelect: onJump },
      "divider",
      {
        key: MENU_KEY.COPY_ID,
        label: t("questionNav.menu.copyId"),
        disabled: !fromId,
        ...(fromId ? {} : { hint: t("questionNav.menu.threadUnknown") }),
        onSelect: () => {
          if (fromId) void copyText(fromId);
        },
      },
    ],
  };
}

function useSubagentView(question: UserQuestionAnchor, onJump: () => void): RowView {
  const { t } = useTranslation("chat");
  const { workerId, workerName: kind, workerTitle: title } = question;
  const chip =
    kind && title
      ? t("questionNav.subagentChip", { kind, title })
      : kind
        ? t("questionNav.subagentChipKind", { kind })
        : t("questionNav.subagentChipGeneric");
  const name = [kind, title].filter(Boolean).join(" · ") || t("questionNav.subagentGeneric");
  const time = timeLabel(question.sourceAt);
  const tipHead = time
    ? t("questionNav.subagentTip", { name, time })
    : t("questionNav.subagentTipNoTime", { name });
  const openHint = subagentOpenHint(t, workerId, kind);
  return {
    kind: ROW_KIND.SUBAGENT,
    chip,
    tipHead,
    entries: [
      ...headEntry(tipHead),
      {
        key: MENU_KEY.OPEN,
        label: t("questionNav.menu.openSubagent"),
        disabled: Boolean(openHint),
        ...(openHint ? { hint: openHint } : {}),
        onSelect: () => {
          if (workerId && !openHint) openSubagent(workerId, title);
        },
      },
      { key: MENU_KEY.JUMP, label: t("questionNav.menu.jump"), onSelect: onJump },
    ],
  };
}

/** 定时、问题已回答、插件继续等：胶囊写来源标签，菜单只有跳到这一轮。 */
function useSystemView(question: UserQuestionAnchor, onJump: () => void): RowView {
  const { t } = useTranslation("chat");
  const label = t(SYSTEM_PIN_LABEL_KEY[systemTurnSourceOfOrigin(question.source)]);
  return {
    kind: ROW_KIND.SYSTEM,
    chip: t("questionNav.systemChip", { label }),
    tipHead: label,
    entries: [
      ...headEntry(label),
      { key: MENU_KEY.JUMP, label: t("questionNav.menu.jump"), onSelect: onJump },
    ],
  };
}

function SourceRowButton({
  view,
  label,
  active,
  idx,
  onJump,
  onHover,
  onMenu,
}: Omit<QuestionSourceRowProps, "question"> & { view: RowView }) {
  const tipText = label ? `${view.tipHead}\n${label}` : view.tipHead;
  return (
    <button
      type="button"
      data-testid="question-nav-item"
      data-source={view.kind}
      className={`sd-questionNav-item ${ROW_TONE_CLASS[view.kind]}${active ? " is-active" : ""}`}
      aria-label={label ? `${view.tipHead} ${label}` : view.tipHead}
      onClick={() => onJump(idx)}
      onMouseEnter={(event) => onHover(tipText, event.currentTarget, true)}
      onContextMenu={(event) => onMenu(event, view.entries)}
    >
      <span className="sd-questionNav-label">{label}</span>
      <span className="sd-questionNav-chip" data-testid="question-nav-chip">
        {view.chip}
      </span>
      <span className="sd-questionNav-tick" aria-hidden />
    </button>
  );
}

function PeerRow(props: QuestionSourceRowProps) {
  const view = usePeerView(props.question, props.liveTitle, () => props.onJump(props.idx));
  return <SourceRowButton {...props} view={view} />;
}

function SubagentRow(props: QuestionSourceRowProps) {
  const view = useSubagentView(props.question, () => props.onJump(props.idx));
  return <SourceRowButton {...props} view={view} />;
}

function SystemRow(props: QuestionSourceRowProps) {
  const view = useSystemView(props.question, () => props.onJump(props.idx));
  return <SourceRowButton {...props} view={view} />;
}

/** 来信行、子代理行或系统轮行；调用方只对这几种来源渲染它。props 不变时不重渲。 */
export const QuestionSourceRow = memo(function QuestionSourceRow(props: QuestionSourceRowProps) {
  if (isPeerQuestion(props.question)) return <PeerRow {...props} />;
  if (isSystemSourceQuestion(props.question)) return <SystemRow {...props} />;
  return <SubagentRow {...props} />;
});
