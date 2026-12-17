/**
 * 系统轮的吸顶精简条：原位提示条整条滚过吸顶线后，在顶上淡入一条单行「图标 标签 · 来源 · 标题 +N」，
 * 点它在条下展开原文浮层（继续吸顶，盖在回答上，不顶动内容）。
 *
 * 它是轮次里原位提示条前面的独立 sticky 兄弟元素：自身高 0、负下边距抵掉 space-y 的间距，
 * 不占布局，原位提示条完全不动，切换时内容不跳。
 */
import { useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { RenderTurn } from "../../../entities/chat/types";
import { ChatMarkdown } from "../../../components/Chat/ChatMarkdown";
import { NoticeStrip } from "../../../shared/ui/NoticeStrip";
import { NOTICE_EASING } from "../../../shared/ui/noticeStripConstants";
import { usePanelDismiss } from "../../../shared/ui/usePanelDismiss";
import {
  toPeerMessages,
  useSegmentMetadataField,
  usePeerMessagesRaw,
} from "../../peer-inbox/peerMessages";
import { CHAT_STACK_GAP_CANCEL_CLASS } from "../render-window/chatSpacing";
import { PIN_BACKDROP_CLASS, PIN_FADE_MS, PIN_PANEL_MAX_HEIGHT_PX } from "./constants";
import {
  isSystemPinOmitted,
  systemPinView,
  type SystemPinEntry,
  type SystemPinView,
} from "./systemTurnPinView";
import { QUESTION_ANSWERS_FIELD } from "./systemTurnText";
import { useRepeatedWakeQuestionKeys } from "./useRepeatedWakeQuestionKeys";
import { useRoundLeadStuck } from "./useRoundLeadStuck";

export interface SystemTurnPinProps {
  /** 本轮首块（系统轮的用户段）。 */
  turn: RenderTurn;
  threadId: string | null;
}

const PANEL_STYLE: CSSProperties = { maxHeight: PIN_PANEL_MAX_HEIGHT_PX };
const FADE_TRANSITION = `opacity ${PIN_FADE_MS}ms ${NOTICE_EASING}`;
const STUCK_STYLE: CSSProperties = { opacity: 1, transition: FADE_TRANSITION };
const IDLE_STYLE: CSSProperties = {
  opacity: 0,
  pointerEvents: "none",
  transition: FADE_TRANSITION,
};

function PinPanel({ entries }: { entries: SystemPinEntry[] }) {
  return (
    <div
      data-testid="system-turn-pin-panel"
      style={PANEL_STYLE}
      className="sd-bubblePanel relative overflow-y-auto overscroll-contain divide-y divide-line rounded-b-lg border-t border-line bg-user-message px-5 py-3 text-caption leading-relaxed text-fg-secondary shadow-lg"
    >
      {entries.map((entry) => (
        <div
          key={entry.key}
          className="py-3 first:pt-0 last:pb-0"
          data-testid="system-turn-pin-entry"
        >
          {entry.heading ? <div className="mb-1 font-medium text-fg">{entry.heading}</div> : null}
          <ChatMarkdown content={entry.body} />
        </div>
      ))}
    </div>
  );
}

export function SystemTurnPin({ turn, threadId }: SystemTurnPinProps) {
  const { t } = useTranslation("chat");
  const peerRaw = usePeerMessagesRaw(threadId, turn.userSegmentId);
  const questionAnswers = useSegmentMetadataField(
    threadId,
    turn.userSegmentId,
    QUESTION_ANSWERS_FIELD,
  );
  // 与原位提示条同一份省略：已在轮中送达过的提问不再写进吸顶条。
  const omitKeys = useRepeatedWakeQuestionKeys(threadId, turn.userSegmentId);
  const view = useMemo(() => {
    const input = { turn, peerMessages: toPeerMessages(peerRaw), questionAnswers, omitKeys };
    return isSystemPinOmitted(input) ? null : systemPinView(input, t);
  }, [omitKeys, peerRaw, questionAnswers, t, turn]);
  // 原位提示条整条不画（唤醒轮只剩已在轮中送达过的提问）时，吸顶条也不画。
  return view ? <PinLayer view={view} leadTurnId={turn.turnId} /> : null;
}

/** 吸顶层：拆成子组件，view 从无到有时吸顶测量随挂载重新绑定。 */
function PinLayer({ view, leadTurnId }: { view: SystemPinView; leadTurnId: string }) {
  const { t } = useTranslation("chat");
  const anchorRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const panelRootRef = useRef<HTMLDivElement>(null);
  const stuck = useRoundLeadStuck(anchorRef, slotRef, leadTurnId);
  const [open, setOpen] = useState(false);
  // 本轮离开吸顶（滚回原位，或下一轮接管吸顶）时收起，下次吸顶从收起态开始。
  if (open && !stuck) setOpen(false);
  const expanded = open && stuck;
  usePanelDismiss(panelRootRef, expanded, () => setOpen(false));
  const hasEntries = view.entries.length > 0;

  return (
    <div
      ref={anchorRef}
      data-testid="system-turn-pin"
      className={`sticky top-0 z-10 h-0 ${CHAT_STACK_GAP_CANCEL_CLASS}`}
    >
      {/* 整层脱离文档流；里面的浮层顺着排在吸顶槽下面，盖在回答上不顶动内容。
          吸顶线只量吸顶槽（底衬 + 精简条），展开浮层不改变它。 */}
      <div
        ref={panelRootRef}
        data-testid="system-turn-pin-layer"
        data-chat-pinned-lead={stuck ? "" : undefined}
        aria-hidden={!stuck}
        inert={!stuck}
        style={stuck ? STUCK_STYLE : IDLE_STYLE}
        className="absolute inset-x-0 top-0"
      >
        <div ref={slotRef} className={`relative ${PIN_BACKDROP_CLASS}`}>
          <NoticeStrip
            testId="system-turn-pin-bar"
            compact={{
              icon: view.icon,
              iconClassName: view.iconClassName,
              label: view.label,
              origin: view.origin,
              title: view.title,
              more: view.more > 0 ? t("systemTurn.pin.more", { n: view.more }) : undefined,
              toggleLabel: hasEntries ? t("systemTurn.pin.original") : undefined,
              expanded,
              onToggle: () => setOpen((value) => !value),
            }}
          />
        </div>
        {expanded && hasEntries ? <PinPanel entries={view.entries} /> : null}
      </div>
    </div>
  );
}
