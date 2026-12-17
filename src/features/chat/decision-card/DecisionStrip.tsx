import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp } from "../../../shared/ui/icons";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { MIRROR_TEXT_SEPARATOR, NAV_I18N } from "../master-slave/question/mirrorConstants";
import {
  DECISION_STRIP_BUTTON_CLASS,
  DECISION_STRIP_CLASS,
  DECISION_STRIP_CURRENT_CLASS,
  DECISION_STRIP_ICON_SIZE,
  DECISION_STRIP_POSITION_CLASS,
  DECISION_STRIP_SPACER_CLASS,
  DECISION_STRIP_SUMMARY_CLASS,
  DECISION_STRIP_TITLE_CLASS,
  DECISION_STRIP_TOGGLE_CLASS,
} from "./pendingStripStyles";
import { DECISION_STATUS_META } from "./decisionStatus";
import { dedupeSummary } from "./dedupeSummary";

const STRIP_I18N = {
  TAG: "masterSlave.question.strip.tag",
  VIEW: "masterSlave.question.strip.view",
  EXPAND: "masterSlave.question.strip.expand",
  COLLAPSE: "masterSlave.question.strip.collapse",
  LOCATE: "masterSlave.question.mirror.action.locate",
} as const;
/** 待确认的状态标签色调：读统一状态表，与卡片上「待确认」同一档。 */
const WAITING_TONE = DECISION_STATUS_META.waiting.tone;

export interface DecisionStripCurrent {
  title: string;
  summary: string;
}

export interface DecisionStripProps {
  /** 状态标签上的件数。 */
  count: number;
  /** 整条的悬停说明（主对话附带来源）。 */
  hint: string;
  /** 当前定位到的那张；没有可定位的条目时为 null。 */
  current: DecisionStripCurrent | null;
  /** 当前在第几条（从 0 起）与可定位的总数。 */
  index: number;
  total: number;
  collapsed: boolean;
  /** 待确认刚清零、仍隐身占着原位。 */
  holding: boolean;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onLocate: () => void;
  /** 只剩一张（或没有可定位条目）时的「查看」；不传就不出这个按钮。 */
  onView?: () => void;
  className?: string;
}

/**
 * 输入框上方的「N 件待确认」提醒条（A 中性细条）：纯展示，不认识数据来源。
 * 展开：状态标签 · 当前卡「标题 · 摘要」· 1/3 · 上一条 · 下一条 · 折叠箭头；
 * 只剩一张时上一条 / 下一条换成「查看」。收起后只剩状态标签和折叠箭头。
 */
export function DecisionStrip({
  count,
  hint,
  current,
  index,
  total,
  collapsed,
  holding,
  onToggle,
  onPrev,
  onNext,
  onLocate,
  onView,
  className,
}: DecisionStripProps) {
  const { t } = useTranslation("chat");
  const toggleLabel = collapsed ? t(STRIP_I18N.EXPAND) : t(STRIP_I18N.COLLAPSE);
  const ToggleIcon = collapsed ? ChevronUp : ChevronDown;
  const summary = current ? dedupeSummary(current.title, current.summary) : "";
  const currentText = current
    ? `${current.title}${summary ? `${MIRROR_TEXT_SEPARATOR}${summary}` : ""}`
    : "";

  return (
    <div
      role="status"
      title={hint}
      data-testid="pending-decision-strip"
      data-collapsed={collapsed || undefined}
      data-reserved={holding || undefined}
      aria-hidden={holding || undefined}
      inert={holding || undefined}
      className={`${DECISION_STRIP_CLASS} ${className ?? ""}`}
    >
      {/* 与卡头的「待确认」同一个标签（带等待圆点），一眼看出说的是同一件事。 */}
      <StatusTag tone={WAITING_TONE}>{t(STRIP_I18N.TAG, { count })}</StatusTag>
      {collapsed || !current ? (
        <span className={DECISION_STRIP_SPACER_CLASS} />
      ) : (
        <button
          type="button"
          className={DECISION_STRIP_CURRENT_CLASS}
          title={`${t(STRIP_I18N.LOCATE)}${MIRROR_TEXT_SEPARATOR}${currentText}`}
          data-testid="pending-decision-current"
          onClick={onLocate}
        >
          <span className={DECISION_STRIP_TITLE_CLASS}>{current.title}</span>
          {summary ? (
            <span className={DECISION_STRIP_SUMMARY_CLASS}>
              {MIRROR_TEXT_SEPARATOR}
              {summary}
            </span>
          ) : null}
        </button>
      )}
      {collapsed ? null : total > 1 ? (
        <>
          <span className={DECISION_STRIP_POSITION_CLASS} data-testid="pending-decision-position">
            {t(NAV_I18N.POSITION, { index: index + 1, count: total })}
          </span>
          <button
            type="button"
            className={DECISION_STRIP_BUTTON_CLASS}
            data-testid="pending-decision-prev"
            onClick={onPrev}
          >
            {t(NAV_I18N.PREV)}
          </button>
          <button
            type="button"
            className={DECISION_STRIP_BUTTON_CLASS}
            data-testid="pending-decision-next"
            onClick={onNext}
          >
            {t(NAV_I18N.NEXT)}
          </button>
        </>
      ) : onView ? (
        <button
          type="button"
          className={DECISION_STRIP_BUTTON_CLASS}
          data-testid="pending-decision-view"
          onClick={onView}
        >
          {t(STRIP_I18N.VIEW)}
        </button>
      ) : null}
      <button
        type="button"
        className={DECISION_STRIP_TOGGLE_CLASS}
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-expanded={!collapsed}
        data-testid="pending-decision-toggle"
        onClick={onToggle}
      >
        <ToggleIcon size={DECISION_STRIP_ICON_SIZE} aria-hidden />
      </button>
    </div>
  );
}
