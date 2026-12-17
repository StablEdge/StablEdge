/**
 * 模型切换分隔行：插在切换后的第一条问题上方，点击跳到轮次顶部的分割线。虚拟列表里它是
 * 独立的一行（窗口可能恰好切在它与下方问题之间），props 全是字符串与按序号调用的稳定回调。
 */
import { memo } from "react";
import { ArrowLeftRight } from "../../../shared/ui/icons";
import type { QuestionNavRowCallbacks } from "./QuestionNavRow";

const NAV_ICON_SIZE = 10;

export interface QuestionNavSwitchRowProps {
  idx: number;
  /** 新模型名、读屏名与悬停提示。 */
  switchTo: string;
  switchLabel: string;
  switchTip: string;
  onJumpSwitch: QuestionNavRowCallbacks["onJumpSwitch"];
  onHover: QuestionNavRowCallbacks["onHover"];
}

export const QuestionNavSwitchRow = memo(function QuestionNavSwitchRow({
  idx,
  switchTo,
  switchLabel,
  switchTip,
  onJumpSwitch,
  onHover,
}: QuestionNavSwitchRowProps) {
  return (
    <button
      type="button"
      data-testid="question-nav-model-switch"
      className="sd-questionNav-item sd-questionNav-switch"
      aria-label={switchLabel}
      onClick={() => onJumpSwitch(idx)}
      onMouseEnter={(event) => onHover(switchTip, event.currentTarget)}
    >
      <span className="sd-questionNav-label">{switchTo}</span>
      <ArrowLeftRight size={NAV_ICON_SIZE} className="sd-questionNav-switchIcon" aria-hidden />
    </button>
  );
});
