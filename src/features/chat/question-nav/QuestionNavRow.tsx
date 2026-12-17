/**
 * 问题导航的一行（普通问题或来源行；模型切换分隔行见 QuestionNavSwitchRow）。props 只有问题、
 * 摘要、是否当前、序号和按序号调用的稳定回调：memo 后当前项变化只重渲新旧两行，
 * 悬停预览卡不经过行（见 QuestionNavTip），悬停不重渲任何行。
 */
import { memo } from "react";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { isUserSteerTurnId } from "../../../entities/chat/userSteer";
import type { TabMenuEntry } from "../../../shared/ui/TabContextMenu";
import { MESSAGE_ORIGIN, MessageOriginBadge } from "../badges/MessageOriginBadge";
import { QuestionSourceRow } from "./QuestionSourceRow";
import { isSourcedQuestion } from "./navRows";

/** 行回调：调用方保证引用稳定（内部转发到最新的跳转函数），不随父组件重渲换新。 */
export interface QuestionNavRowCallbacks {
  onJump: (idx: number) => void;
  /** 跳到模型切换分隔线（轮次顶部）。 */
  onJumpSwitch: (idx: number) => void;
  onHover: (text: string, element: HTMLElement, source?: boolean) => void;
  onMenu: (event: React.MouseEvent<HTMLElement>, entries: TabMenuEntry[]) => void;
}

export interface QuestionNavRowProps extends Omit<QuestionNavRowCallbacks, "onJumpSwitch"> {
  question: UserQuestionAnchor;
  label: string;
  active: boolean;
  idx: number;
  /** 来信行的对话实时标题（见 QuestionSourceRowProps.liveTitle）；其余行不传。 */
  liveTitle?: string;
}

export const QuestionNavRow = memo(function QuestionNavRow({
  question,
  label,
  active,
  idx,
  liveTitle,
  onJump,
  onHover,
  onMenu,
}: QuestionNavRowProps) {
  if (isSourcedQuestion(question)) {
    return (
      <QuestionSourceRow
        question={question}
        label={question.content ? label : ""}
        active={active}
        idx={idx}
        liveTitle={liveTitle}
        onJump={onJump}
        onHover={onHover}
        onMenu={onMenu}
      />
    );
  }
  return (
    <button
      type="button"
      data-testid="question-nav-item"
      className={`sd-questionNav-item${active ? " is-active" : ""}`}
      onClick={() => onJump(idx)}
      onMouseEnter={(event) => onHover(label, event.currentTarget)}
    >
      {/* 徽标放在标签里，导航收起时随标签一起隐去。 */}
      <span className="sd-questionNav-label">
        {isUserSteerTurnId(question.turnId) && (
          <MessageOriginBadge origin={MESSAGE_ORIGIN.USER_STEER} className="me-1" />
        )}
        {label}
      </span>
      <span className="sd-questionNav-tick" aria-hidden />
    </button>
  );
});
