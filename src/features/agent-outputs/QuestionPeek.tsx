import { useMemo, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { X } from "../../shared/ui/icons";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import type { KnownThreadQuestion } from "../chat/master-slave/question/questionApi";
import {
  formatQuestionSource,
  questionSourceLabel,
} from "../chat/master-slave/question/questionSource";
import { formatPeekTimeMs } from "./artifactRows";
import {
  ARTIFACT_PEEK_DISMISS_CLASS,
  ARTIFACT_PEEK_ROW_CLASS,
  ARTIFACT_ROW_ACTION_ICON_SIZE,
  ARTIFACT_ROW_TIME_CLASS,
  QUESTION_PEEK_SOURCE_CLASS,
} from "./drawerConstants";
import { PeekFrame } from "./PeekFrame";

interface QuestionPeekRowProps {
  question: KnownThreadQuestion;
  source: string;
  onOpen: (questionId: string) => void;
  onDismiss: (questionId: string) => void;
}

function QuestionPeekRow({ question, source, onOpen, onDismiss }: QuestionPeekRowProps) {
  // 「不再提示」与产物小窗同一句，直接复用。
  const { t } = useTranslation("artifacts");
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.key !== "Enter") return;
    event.preventDefault();
    onOpen(question.id);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      data-question-peek-row={question.id}
      aria-label={question.title}
      className={ARTIFACT_PEEK_ROW_CLASS}
      onClick={() => onOpen(question.id)}
      onKeyDown={onKeyDown}
    >
      <span className="min-w-0 flex-1 truncate text-body text-fg">{question.title}</span>
      <span className={QUESTION_PEEK_SOURCE_CLASS} title={source}>
        {source}
      </span>
      <span className={ARTIFACT_ROW_TIME_CLASS}>{formatPeekTimeMs(question.created_at_ms)}</span>
      <button
        type="button"
        className={ARTIFACT_PEEK_DISMISS_CLASS}
        title={t("peek.dismissOne")}
        aria-label={t("peek.dismissOne")}
        onClick={(event) => {
          event.stopPropagation();
          onDismiss(question.id);
        }}
      >
        <X size={ARTIFACT_ROW_ACTION_ICON_SIZE} />
      </button>
    </div>
  );
}

export interface QuestionPeekProps {
  masterId: string;
  /** 收起时新到的待答问题，新到在前；为空或不该显示时小窗淡出。 */
  rows: KnownThreadQuestion[];
  visible: boolean;
  top: number;
  entryBarWidth: number;
  /** 点一行：打开待确定并定位到这张卡。 */
  onOpenQuestion: (questionId: string) => void;
  /** ⤢：打开待确定。 */
  onExpand: () => void;
  onDismissOne: (questionId: string) => void;
  onDismissAll: () => void;
}

/**
 * 「待确定新问题」小窗：外观与交互照搬「本对话新产物」小窗。每行问题标题 · 来源协作对话 · 时间；
 * 与产物小窗同时出现时叠在它上方（位置由抽屉算好传入）。
 */
export function QuestionPeek({
  masterId,
  rows,
  visible,
  top,
  entryBarWidth,
  onOpenQuestion,
  onExpand,
  onDismissOne,
  onDismissAll,
}: QuestionPeekProps) {
  const { t } = useTranslation("chat");
  const threads = useChatStore((s) => s.threads);
  // 淡出期间保留最后一批行，不让小窗在动画里先塌成空壳。
  const lastRowsRef = useRef(rows);
  if (visible) lastRowsRef.current = rows;
  const shown = visible ? rows : lastRowsRef.current;
  const sources = useMemo(() => {
    const titleOf = (id: string) =>
      resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? "");
    return new Map(
      shown.map((question) => [
        question.id,
        formatQuestionSource(questionSourceLabel(question, masterId, titleOf), t),
      ]),
    );
  }, [shown, masterId, threads, t]);

  return (
    <PeekFrame
      testId="question-peek"
      visible={visible}
      top={top}
      entryBarWidth={entryBarWidth}
      count={shown.length}
      labels={{
        title: t("masterSlave.question.peek.title"),
        aria: t("masterSlave.question.peek.aria", { count: shown.length }),
        expand: t("masterSlave.question.peek.expand"),
        dismissAll: t("masterSlave.question.peek.dismissAll"),
      }}
      onExpand={onExpand}
      onDismissAll={onDismissAll}
    >
      {shown.map((question) => (
        <QuestionPeekRow
          key={question.id}
          question={question}
          source={sources.get(question.id) ?? ""}
          onOpen={onOpenQuestion}
          onDismiss={onDismissOne}
        />
      ))}
    </PeekFrame>
  );
}
