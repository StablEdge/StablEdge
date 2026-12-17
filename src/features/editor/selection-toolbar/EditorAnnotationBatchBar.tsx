import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eraser, MessagesSquare, Quote } from "../../../shared/ui/icons";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import { SEND_FEEDBACK_MS } from "../markdown-annotations/constants";
import { ANNOTATION_FAB_CLASS } from "./annotationSendParts";
import { editorAnnotationsToChatContent, openAnnotationsInNewChat } from "./editorAnnotationChat";
import type { EditorAnnotationBatchBarProps } from "./selectionToolbarTypes";

const BATCH_FEEDBACK = {
  REFERENCED: "referenced",
  NEW_CHAT: "newChat",
  FAILED: "failed",
} as const;
type BatchFeedback = (typeof BATCH_FEEDBACK)[keyof typeof BATCH_FEEDBACK];

/**
 * 底部正中。absolute 加 left-1/2 时按内容收缩的宽度只有容器的一半，窄编辑区里文字会折行；
 * 用 w-max 按整行文字定宽，文字不换行。
 */
const BAR_POSITION_CLASS =
  "absolute bottom-4 left-1/2 z-10 flex w-max -translate-x-1/2 whitespace-nowrap";

const FEEDBACK_KEY: Record<BatchFeedback, string> = {
  [BATCH_FEEDBACK.REFERENCED]: "annotations.send.feedback.referenced",
  [BATCH_FEEDBACK.NEW_CHAT]: "selectionToolbar.feedback.newChat",
  [BATCH_FEEDBACK.FAILED]: "selectionToolbar.feedback.failed",
};

/**
 * 编辑区底部正中的待提交标注条：「N 条标注 · 引用到当前对话 · 新建对话处理 · 清空」。
 * 外观沿用 Markdown 预览的发送按钮；平时半透明，悬停、聚焦或刚提交完时完全显示。
 */
export function EditorAnnotationBatchBar<A>({ session }: EditorAnnotationBatchBarProps<A>) {
  const { t } = useTranslation("editor");
  const { annotations, clear } = session;
  const [feedback, setFeedback] = useState<BatchFeedback | null>(null);
  const timerRef = useRef<number | null>(null);
  const contentRef = useRef<ComposerContent>("");
  const flash = useCallback((next: BatchFeedback) => {
    setFeedback(next);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setFeedback(null), SEND_FEEDBACK_MS);
  }, []);
  const composer = useCopyToComposer(
    useCallback(() => contentRef.current, []),
    useCallback(() => {
      clear();
      flash(BATCH_FEEDBACK.REFERENCED);
    }, [clear, flash]),
  );
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  if (annotations.length === 0 && !feedback) return null;
  const busy = annotations.length === 0;
  const toChat = () => {
    contentRef.current = editorAnnotationsToChatContent(annotations, t);
    composer.start();
  };
  const newChat = () => {
    if (openAnnotationsInNewChat(annotations, t)) {
      clear();
      flash(BATCH_FEEDBACK.NEW_CHAT);
    } else {
      flash(BATCH_FEEDBACK.FAILED);
    }
  };

  if (composer.choosing) {
    return (
      <div
        className={`${BAR_POSITION_CLASS} items-center rounded-xl border border-line bg-surface-elevated p-1 text-caption shadow-lg`}
        data-testid="editor-annotation-batch-bar"
      >
        <ComposerTargetChoices
          layout="row"
          targets={composer.targets}
          onPick={composer.pick}
          onCancel={composer.cancel}
        />
      </div>
    );
  }

  const noTarget = composer.targets.length === 0;
  return (
    <div
      className={`${BAR_POSITION_CLASS} overflow-hidden rounded-full shadow-lg transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 ${
        feedback ? "opacity-100" : "opacity-30"
      }`}
      data-testid="editor-annotation-batch-bar"
    >
      {feedback ? (
        <span className={ANNOTATION_FAB_CLASS}>{t(FEEDBACK_KEY[feedback])}</span>
      ) : (
        <>
          <span className={`${ANNOTATION_FAB_CLASS} pointer-events-none`}>
            {t("selectionToolbar.batch.count", { count: annotations.length })}
          </span>
          <button
            type="button"
            className={`${ANNOTATION_FAB_CLASS} border-l border-brand-600`}
            disabled={busy || noTarget}
            title={noTarget ? t("annotations.send.noTarget") : undefined}
            onClick={toChat}
            data-testid="editor-annotation-batch-to-chat"
          >
            <Quote size={15} aria-hidden="true" />
            {t("selectionToolbar.batch.toChat")}
          </button>
          <button
            type="button"
            className={`${ANNOTATION_FAB_CLASS} border-l border-brand-600`}
            disabled={busy}
            onClick={newChat}
            data-testid="editor-annotation-batch-new-chat"
          >
            <MessagesSquare size={15} aria-hidden="true" />
            {t("selectionToolbar.batch.newChat")}
          </button>
          <button
            type="button"
            className={`${ANNOTATION_FAB_CLASS} border-l border-brand-600`}
            disabled={busy}
            onClick={clear}
            data-testid="editor-annotation-batch-clear"
          >
            <Eraser size={15} aria-hidden="true" />
            {t("selectionToolbar.batch.clear")}
          </button>
        </>
      )}
    </div>
  );
}
