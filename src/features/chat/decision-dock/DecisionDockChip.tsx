import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  MessageCircleQuestion,
  X,
} from "../../../shared/ui/icons";
import { DOCK_BUTTON, DOCK_CHIP_ICON_SIZE } from "../dock-chips/constants";
import { DockChip } from "../dock-chips/DockChip";
import { useDockHost } from "../dock-chips/dockHostContext";
import { revealDecision } from "../decision-card/revealDecision";
import { usePendingDecisions, type PendingDecisions } from "../decision-card/usePendingDecisions";
import { useChatStore } from "../../../stores/chatStore";
import { openQuestionPanel } from "../master-slave/question/questionNavigation";
import { usePendingStripReserve } from "../master-slave/question/usePendingStripReserve";
import { resolveRegisteredDecision } from "../master-slave/question/registeredDecisionSegment";
import {
  DECISION_DOCK_DONE_CLASS,
  DECISION_DOCK_I18N,
  DECISION_DOCK_SMALL_ICON_SIZE,
  DECISION_DOCK_TEST_ID,
} from "./constants";
import { DecisionInlineCard } from "./DecisionInlineCard";
import { useDecisionCursor, useDecisionFlash } from "./useDecisionCursor";

interface ChipBodyProps {
  view: PendingDecisions;
  /** 胶囊上的件数；占位时是清零前最后一次显示的件数。 */
  count: number;
  holding: boolean;
}

function ChipBody({ view, count, holding }: ChipBodyProps) {
  const { t } = useTranslation("chat");
  const host = useDockHost();
  const cursor = useDecisionCursor(view.decisions);
  const flashKey = useDecisionFlash(view.count);
  const current = cursor.current;
  const open = host?.openKind === "decision";
  const setOpen = host?.setOpen;
  // 全部答完：泡泡收起，胶囊换成淡色的「已全部处理」占着原位。
  useEffect(() => {
    if (holding && open) setOpen?.(null);
  }, [holding, open, setOpen]);
  const label = current
    ? current.label.kind === "key"
      ? t(current.label.key)
      : current.label.text
    : "";
  const summary = current?.summary || label;
  const close = () => host?.setOpen(null);
  // 在对话中查看：走原来的定位高亮；主对话里一件可定位的都没有（表还没读完）时打开待确定。
  const locate = () => {
    if (current) revealDecision(current);
    else if (view.source === "table") openQuestionPanel(view.ownerId);
    close();
  };

  const position =
    cursor.count > 1 ? (
      <span className="flex items-center gap-1">
        <span className="px-1 tabular-nums">
          {t(DECISION_DOCK_I18N.POSITION, { index: cursor.index + 1, count: cursor.count })}
        </span>
        <button
          type="button"
          data-testid={DECISION_DOCK_TEST_ID.PREV}
          aria-label={t(DECISION_DOCK_I18N.PREV)}
          title={t(DECISION_DOCK_I18N.PREV)}
          className={DOCK_BUTTON.icon}
          onClick={() => cursor.go(-1)}
        >
          <ChevronLeft size={DOCK_CHIP_ICON_SIZE} aria-hidden />
        </button>
        <button
          type="button"
          data-testid={DECISION_DOCK_TEST_ID.NEXT}
          aria-label={t(DECISION_DOCK_I18N.NEXT)}
          title={t(DECISION_DOCK_I18N.NEXT)}
          className={DOCK_BUTTON.icon}
          onClick={() => cursor.go(1)}
        >
          <ChevronRight size={DOCK_CHIP_ICON_SIZE} aria-hidden />
        </button>
      </span>
    ) : undefined;
  const actions = (
    <>
      <button
        type="button"
        data-testid={DECISION_DOCK_TEST_ID.LOCATE}
        className={DOCK_BUTTON.secondary}
        onClick={locate}
      >
        {t(DECISION_DOCK_I18N.LOCATE)}
        <ArrowUpRight size={DECISION_DOCK_SMALL_ICON_SIZE} aria-hidden />
      </button>
      <button
        type="button"
        data-testid={DECISION_DOCK_TEST_ID.CLOSE}
        aria-label={t(DECISION_DOCK_I18N.CLOSE)}
        title={t(DECISION_DOCK_I18N.CLOSE)}
        className={DOCK_BUTTON.icon}
        onClick={close}
      >
        <X size={DOCK_CHIP_ICON_SIZE} aria-hidden />
      </button>
    </>
  );

  return (
    <DockChip
      kind="decision"
      testId={DECISION_DOCK_TEST_ID.CHIP}
      icon={
        holding ? (
          <Check size={DOCK_CHIP_ICON_SIZE} />
        ) : (
          <MessageCircleQuestion size={DOCK_CHIP_ICON_SIZE} />
        )
      }
      attention={!holding}
      flashKey={flashKey}
      settled={holding}
      segments={
        holding
          ? [
              {
                id: "done",
                content: t(DECISION_DOCK_I18N.DONE),
                className: DECISION_DOCK_DONE_CLASS,
              },
            ]
          : [
              { id: "count", content: t(DECISION_DOCK_I18N.COUNT, { count }) },
              { id: "summary", content: summary, secondary: true, title: summary || undefined },
            ]
      }
      bubble={{ title: t(DECISION_DOCK_I18N.TITLE), end: position, actions }}
    >
      <DecisionInlineCard key={current?.id ?? ""} decision={current} />
    </DockChip>
  );
}

/**
 * 停靠条里的「N 件待确认」胶囊（12-09，取代输入框上方那条独立的待确认条）：固定排在这一行第一个，
 * 琥珀色醒目样式，新出现或件数变多时光晕闪 3 次。点开在上方就地作答，不跳转、不切对话；
 * 多件时答完一件自动换下一件，全部答完胶囊消失、泡泡随之收起。
 * 数据与原来的提醒条同一口径（`usePendingDecisions`）：主对话读待确定表，其余对话读本对话消息段。
 */
export function DecisionDockChip({ threadId }: { threadId: string | null }) {
  const view = usePendingDecisions(threadId, resolveRegisteredDecision);
  if (!view) return null;
  // 换对话就换一份光标、闪烁与占位状态。
  return <ChipReserve key={view.ownerId} view={view} />;
}

/**
 * 答完最后一件时不立刻卸载：显示淡色的「✓ 待确认已全部处理」占着原位到下一轮开始，
 * 停靠条高度和其他胶囊位置都不变，输入区与消息列表不跳。不再隐身：只剩它一个时会留下一整行透明空白（P-008）。
 */
function ChipReserve({ view }: { view: PendingDecisions }) {
  const streaming = useChatStore((s) => Boolean(s.streamingByThread[view.ownerId]));
  const reserve = usePendingStripReserve(view.ownerId, view.count, streaming);
  if (!reserve.present || reserve.count <= 0) return null;
  return <ChipBody view={view} count={reserve.count} holding={reserve.holding} />;
}
