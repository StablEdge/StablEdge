import { useTranslation } from "react-i18next";
import { MessageCircleQuestion } from "../../shared/ui/icons";
import { QuestionPendingCount } from "../chat/master-slave/question/QuestionPendingBadge";
import { useMasterPendingCount } from "../chat/master-slave/question/useMasterPendingCount";
import { useQuestionStore } from "../chat/master-slave/question/questionStore";
import {
  ARTIFACT_ENTRY_BADGE_POSITION_CLASS,
  ARTIFACT_ENTRY_BUMP_CLASS,
  ARTIFACT_ENTRY_CLASS,
  ARTIFACT_ENTRY_HIDDEN_CLASS,
  ARTIFACT_ENTRY_ICON_SIZE,
  ARTIFACT_ENTRY_PRESSED_CLASS,
  ARTIFACT_ENTRY_TIP_CLASS,
} from "./drawerConstants";
import { useRiseCounter } from "./useRiseCounter";

export interface QuestionEntryProps {
  /** 待确定表记在谁名下（当前对话自己）。 */
  masterId: string;
  hidden: boolean;
  /** 窗口正开着待确定面板：按下态，再点一次收起。 */
  pressed: boolean;
  controlsId: string;
  onToggle: () => void;
}

/**
 * 一级入口栏里的「待确定」：与「产物」、编辑器开关同款图标按钮，右上角叠待答数（黄色角标，
 * 和左栏主对话行的待答数同色）。
 * 待答数变多时轻跳一次（挂载时已有的不算）。
 */
export function QuestionEntry({
  masterId,
  hidden,
  pressed,
  controlsId,
  onToggle,
}: QuestionEntryProps) {
  const { t } = useTranslation("chat");
  const pending = useMasterPendingCount(masterId);
  // 待答数拿到之前暂为 0，首次拿到只当基线，不当成新问题。
  const known = useQuestionStore((s) => s.byMaster[masterId] !== undefined);
  const bumps = useRiseCounter(pending, { ready: known });
  const label = t("masterSlave.question.section.questions");
  const tone = hidden ? ARTIFACT_ENTRY_HIDDEN_CLASS : pressed ? ARTIFACT_ENTRY_PRESSED_CLASS : "";
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`${ARTIFACT_ENTRY_CLASS} ${tone}`}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={pressed}
      aria-controls={controlsId}
      tabIndex={hidden ? -1 : 0}
      data-testid="question-entry"
    >
      <span
        key={bumps}
        className={bumps !== 0 ? `${ARTIFACT_ENTRY_BUMP_CLASS} grid` : "grid"}
        data-testid="question-entry-icon"
      >
        <MessageCircleQuestion size={ARTIFACT_ENTRY_ICON_SIZE} />
      </span>
      {pending > 0 ? (
        <span className={ARTIFACT_ENTRY_BADGE_POSITION_CLASS}>
          <QuestionPendingCount count={pending} />
        </span>
      ) : null}
      <span className={ARTIFACT_ENTRY_TIP_CLASS} aria-hidden="true">
        {label}
      </span>
    </button>
  );
}
