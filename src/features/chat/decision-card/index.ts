export { DecisionCard, type DecisionCardProps } from "./DecisionCard";
export {
  DeadlineChip,
  DecisionHeader,
  DecisionOutcomeRow,
  type DecisionHeaderProps,
  type DecisionOutcomeRowProps,
} from "./DecisionCardParts";
export {
  DECISION_STATUSES,
  DECISION_STATUS_META,
  isDecisionStatus,
  isDecisionWaiting,
  toDecisionStatus,
  type DecisionStatus,
} from "./decisionStatus";
export {
  useDeadlineChip,
  useDecisionDeadline,
  type DeadlineChipInput,
  type DecisionDeadline,
} from "./useDecisionDeadline";
export {
  createDecisionRegistry,
  decisionOutcomeKey,
  decisionTitleKey,
  type DecisionKind,
  type DecisionRegistry,
} from "./decisionRegistry";
export { openCardTimeoutSettings } from "./cardTimeoutSettingsNav";
export { dedupeSummary, dedupeSummaryNode } from "./dedupeSummary";
export {
  APPROVAL_DEADLINE_TEXT_KEY,
  useApprovalDeadlineChip,
  type ApprovalTiming,
} from "./kinds/approvalTiming";
export { TimeoutHintPopover } from "./TimeoutHintPopover";
export { DecisionStrip, type DecisionStripCurrent, type DecisionStripProps } from "./DecisionStrip";
export {
  describeDecisionSegment,
  isWaitingDecisionSegment,
  questionDecisions,
  segmentDecisions,
  type DecisionLabel,
  type DecisionSegmentInfo,
  type DecisionSegmentResolver,
  type PendingDecision,
  type PendingDecisionTarget,
} from "./pendingDecisionModel";
export { useDecisionNavigator, type DecisionNavigator } from "./useDecisionNavigator";
// usePendingDecisions / revealDecision 依赖问题表、对话切换等运行时模块，不从入口导出：
// 卡片组件经入口引外壳时不把这些拖进来，避免成环。用到的地方直接按文件引。
