import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../../stores/chatActions/threadTitle";
import { DecisionStrip } from "../../decision-card/DecisionStrip";
import type { PendingDecision } from "../../decision-card/pendingDecisionModel";
import { revealDecision } from "../../decision-card/revealDecision";
import { useDecisionNavigator } from "../../decision-card/useDecisionNavigator";
import {
  usePendingDecisions,
  type PendingDecisions,
} from "../../decision-card/usePendingDecisions";
import { EMPTY_MASTER_QUESTIONS, useQuestionStore } from "./questionStore";
import { openQuestionPanel } from "./questionNavigation";
import {
  PENDING_STRIP_SOURCE_MAX,
  pendingSourceTitles,
  usePendingStripStore,
} from "./pendingStrip";
import { QUESTION_SOURCE_I18N } from "./questionSource";
import { usePendingStripReserve } from "./usePendingStripReserve";
import { resolveRegisteredDecision } from "./registeredDecisionSegment";
import { PENDING_STRIP_RESERVED_CLASS } from "./constants";

/** 悬停说明：「N 件事等你确定」，主对话再附上来源（来源不再占条上的位置）。 */
function useStripHint(view: PendingDecisions, count: number): string {
  const { t } = useTranslation("chat");
  const masterId = view.source === "table" ? view.ownerId : null;
  const questions = useQuestionStore((s) =>
    masterId
      ? (s.byMaster[masterId] ?? EMPTY_MASTER_QUESTIONS).questions
      : EMPTY_MASTER_QUESTIONS.questions,
  );
  const threads = useChatStore((s) => s.threads);
  const countText = t("masterSlave.question.strip.count", { count });
  const sourceText = useMemo(() => {
    if (!masterId) return "";
    const sources = pendingSourceTitles(
      questions,
      masterId,
      (id) => resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? ""),
      PENDING_STRIP_SOURCE_MAX,
      t(QUESTION_SOURCE_I18N.SELF),
    );
    if (sources.titles.length === 0) return "";
    return (
      t("masterSlave.question.strip.from", {
        // 引号随语言；需要分隔空格的语言在模板末尾自带空格（i18n 不允许空串分隔符），拼好后去尾。
        titles: sources.titles
          .map((title) => t("masterSlave.question.strip.title", { title }))
          .join("")
          .trim(),
      }) +
      (sources.overflow > 0
        ? t("masterSlave.question.strip.more", { count: sources.overflow })
        : "")
    );
  }, [masterId, questions, threads, t]);
  return `${countText}${sourceText}`;
}

function StripBody({ view }: { view: PendingDecisions }) {
  const { t } = useTranslation("chat");
  const { ownerId } = view;
  const streaming = useChatStore((s) => Boolean(s.streamingByThread[ownerId]));
  // 处理完最后一件时不立刻卸载：隐身占位到下一轮开始，输入区与消息列表不跳动。
  const reserve = usePendingStripReserve(ownerId, view.count, streaming);
  const collapsed = usePendingStripStore((s) => Boolean(s.collapsed[ownerId]));
  const setCollapsed = usePendingStripStore((s) => s.setCollapsed);
  const nav = useDecisionNavigator<PendingDecision>(view.decisions, revealDecision);
  const hint = useStripHint(view, reserve.count);
  if (!reserve.present || reserve.count <= 0) return null;

  const current = nav.current
    ? {
        title: nav.current.label.kind === "key" ? t(nav.current.label.key) : nav.current.label.text,
        summary: nav.current.summary,
      }
    : null;
  // 只剩一张时「查看」就是定位它；主对话里一张可定位的都没有（如表还没读完）时打开待确定。
  const onView = nav.current
    ? nav.revealCurrent
    : view.source === "table"
      ? () => openQuestionPanel(ownerId)
      : undefined;

  return (
    <DecisionStrip
      count={reserve.count}
      hint={hint}
      current={current}
      index={nav.index}
      total={nav.count}
      collapsed={collapsed}
      holding={reserve.holding}
      className={reserve.holding ? PENDING_STRIP_RESERVED_CLASS : ""}
      onToggle={() => setCollapsed(ownerId, !collapsed)}
      onPrev={() => nav.go(-1)}
      onNext={() => nav.go(1)}
      onLocate={nav.revealCurrent}
      onView={onView}
    />
  );
}

/**
 * 输入框上方的「N 件待确认」提醒条（统一卡片方案 S5，A 中性细条）：主对话按待确定表统计，
 * 普通对话和从对话按本对话消息流里还在等的卡统计；子代理线程不出现。只做提示和定位，不加面板。
 */
export function PendingDecisionStrip({ threadId }: { threadId: string | null }) {
  const view = usePendingDecisions(threadId, resolveRegisteredDecision);
  if (!view) return null;
  // 换对话就换一份导航光标与占位状态。
  return <StripBody key={view.ownerId} view={view} />;
}
