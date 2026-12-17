import type { ReactNode } from "react";
import { CardTimeoutToggle } from "../../../components/Chat/chatCards/CardTimeoutToggle";
import { CHAT_BLOCK_CLASS } from "../surface/chatSurfaceStyles";
import {
  DECISION_FOOTER_CLASS,
  DECISION_FOOTER_HINT_CLASS,
  DECISION_SOURCE_CLASS,
} from "./constants";
import { DecisionHeader, type DecisionHeaderProps } from "./DecisionCardParts";
import { isDecisionWaiting } from "./decisionStatus";

/**
 * 「待你确认」卡的外壳：卡头 · 来源行 · 正文 · 操作区，只写这一份。
 *
 * 外壳不认识任何具体的卡：命令、diff、表单、勾选表都是各卡传进来的 `children`，
 * 按钮是 `actions`。卡头的倒计时短标、状态标签和底栏的「不自动过期」开关由外壳统一摆放，
 * 新卡不走外壳过不了门禁（`decisionCard.guard.test.ts`）。
 *
 * 结束后要收成一行的卡用 `DecisionOutcomeRow`，不在这里渲染。
 */
export type DecisionCardProps = DecisionHeaderProps & {
  /** 卡头下面的来源说明（子代理、办公室成员、会话来源）。 */
  source?: ReactNode;
  children?: ReactNode;
  /** 底栏左侧的提示（进度、快捷键、过期说明）。 */
  footerHint?: ReactNode;
  /** 底栏按钮，排在「不自动过期」开关左边。 */
  actions?: ReactNode;
  /** 排在开关右边的按钮（提问卡的「提交」）。 */
  trailingActions?: ReactNode;
  /** 卡片的限时类别；给了才显示「不自动过期」开关。 */
  timeoutCategory?: string;
  /** 卡片已过期：开关只影响之后的同类卡片，提示语据此改写。 */
  timeoutExpired?: boolean;
  /** 不出底栏（如已回答的提问卡）。 */
  hideFooter?: boolean;
  testId?: string;
  /** 根节点追加的布局类（如挂在输入框上方的中断卡）；外观仍由外壳决定。 */
  className?: string;
  /** 根节点的 `data-state`，卡片自己的细分状态（比状态表更细）。 */
  dataState?: string;
};

export function DecisionCard({
  source,
  children,
  footerHint,
  actions,
  trailingActions,
  timeoutCategory,
  timeoutExpired = false,
  hideFooter = false,
  testId,
  className,
  dataState,
  ...header
}: DecisionCardProps) {
  const showToggle =
    timeoutCategory !== undefined && (isDecisionWaiting(header.status) || timeoutExpired);
  const showFooter =
    !hideFooter &&
    (footerHint !== undefined ||
      actions !== undefined ||
      trailingActions !== undefined ||
      showToggle);
  return (
    <div
      className={className ? `${CHAT_BLOCK_CLASS} ${className}` : CHAT_BLOCK_CLASS}
      data-testid={testId ?? "decision-card"}
      data-decision-status={header.status}
      data-state={dataState}
    >
      <DecisionHeader {...header} />
      {source ? <div className={DECISION_SOURCE_CLASS}>{source}</div> : null}
      {children}
      {showFooter ? (
        <div className={DECISION_FOOTER_CLASS} data-testid="decision-card-footer">
          {footerHint ? <span className={DECISION_FOOTER_HINT_CLASS}>{footerHint}</span> : null}
          {actions}
          {showToggle ? (
            <CardTimeoutToggle category={timeoutCategory} expired={timeoutExpired} />
          ) : null}
          {trailingActions}
        </div>
      ) : null}
    </div>
  );
}
