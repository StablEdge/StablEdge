import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  Copy,
  MessageSquareText,
  Pencil,
  TextCursorInput,
  Trash2,
} from "../../../shared/ui/icons";
import { DropdownShell } from "../../../shared/ui/overlay";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import { isAwaitingReply, type MarkdownAnnotation } from "./annotationFormat";
import { quotePreview } from "./annotationChat";
import { ColorSwatch } from "./ColorSwatch";
import { COPIED_FEEDBACK_MS } from "./constants";

interface AnnotationPanelProps {
  annotations: readonly MarkdownAnnotation[];
  /** 已在正文里找到原文的备注 id；不在其中的显示为「原文已修改」。 */
  anchoredIds: ReadonlySet<string>;
  editable: boolean;
  /** 若干条备注 → 复制到剪贴板的文字（带出处）。 */
  toChatText: (ids: readonly string[]) => string;
  /** 若干条备注 → 写进输入框的内容（原文落成行范围引用块）。 */
  toChatContent: (ids: readonly string[]) => ComposerContent;
  onLocate: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}

const ICON_BUTTON_CLASS =
  "flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-active hover:text-fg";

/** 预览右下角的悬浮按钮，点开列出全部备注；点一条定位到原文。 */
export function AnnotationPanel({
  annotations,
  anchoredIds,
  editable,
  toChatText,
  toChatContent,
  onLocate,
  onEdit,
  onDelete,
}: AnnotationPanelProps) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const count = annotations.length;
  const allIds = annotations.map((annotation) => annotation.id);
  // 多个对话分屏时先选分屏再写入：记下这次要写哪几条。
  const pendingIdsRef = useRef<readonly string[]>([]);
  const getChatText = useCallback(() => toChatContent(pendingIdsRef.current), [toChatContent]);
  const closePanel = useCallback(() => setOpen(false), []);
  const composer = useCopyToComposer(getChatText, closePanel);
  const { cancel: cancelChoice } = composer;
  useEffect(() => {
    if (!open) cancelChoice();
  }, [cancelChoice, open]);
  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );
  const canCopyToChat = composer.targets.length > 0;
  const copyToChat = (ids: readonly string[]) => {
    pendingIdsRef.current = ids;
    composer.start();
  };
  const copy = (id: string) => {
    void navigator.clipboard.writeText(toChatText([id]));
    setCopiedId(id);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopiedId(null), COPIED_FEEDBACK_MS);
  };

  return (
    <DropdownShell
      open={open}
      role="dialog"
      onOpenChange={setOpen}
      placement="top-end"
      className="flex w-80 flex-col rounded-xl border border-line bg-surface text-body shadow-lg"
      floatingProps={{ "data-testid": "annotation-panel" }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          ref={ref}
          type="button"
          {...getReferenceProps()}
          aria-label={t("annotations.fabLabel", { count })}
          title={t("annotations.fabLabel", { count })}
          className="absolute bottom-4 right-5 z-10 flex h-10 items-center gap-1.5 rounded-full border border-line bg-surface-elevated px-3 text-caption text-fg-secondary shadow-lg hover:bg-surface-hover hover:text-fg"
        >
          <MessageSquareText size={16} aria-hidden="true" />
          {count > 0 && <span className="font-medium tabular-nums">{count}</span>}
        </button>
      )}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <span className="font-medium text-fg">{t("annotations.panelTitle")}</span>
        <span className="text-caption text-fg-subtle">{t("annotations.count", { count })}</span>
        <span className="flex-1" />
        {canCopyToChat && count > 0 && !composer.choosing && (
          <button
            type="button"
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-caption text-fg-secondary hover:bg-surface-hover hover:text-fg"
            onClick={() => copyToChat(allIds)}
          >
            <TextCursorInput size={13} aria-hidden="true" />
            {t("annotations.copyAllToChat")}
          </button>
        )}
      </div>
      {composer.choosing ? (
        <div className="p-1.5">
          <ComposerTargetChoices
            layout="list"
            targets={composer.targets}
            onPick={composer.pick}
            onCancel={composer.cancel}
          />
        </div>
      ) : count === 0 ? (
        <p className="px-3 py-6 text-center text-caption text-fg-subtle">
          {t("annotations.empty")}
        </p>
      ) : (
        <ol className="min-h-0 flex-1 overflow-y-auto p-1">
          {annotations.map((annotation) => {
            const anchored = anchoredIds.has(annotation.id);
            return (
              <li key={annotation.id} className="group relative rounded-lg hover:bg-surface-hover">
                <button
                  type="button"
                  disabled={!anchored}
                  onClick={() => onLocate(annotation.id)}
                  className="flex w-full items-start gap-2 px-2.5 py-2 text-left disabled:cursor-default"
                >
                  <span className="mt-1 shrink-0">
                    <ColorSwatch
                      color={annotation.color}
                      label={t(`annotations.color.${annotation.color}`)}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-caption text-fg-muted">
                      {quotePreview(annotation.quote)}
                    </span>
                    <span className="mt-0.5 line-clamp-3 block whitespace-pre-wrap text-body text-fg">
                      {annotation.note || t("annotations.noNote")}
                    </span>
                    {annotation.replies.length > 0 && (
                      <span className="mt-0.5 block text-micro text-fg-subtle">
                        {t("annotations.thread.replyCount", { count: annotation.replies.length })}
                        {isAwaitingReply(annotation) && (
                          <span className="ml-1.5 text-brand-500">
                            {t("annotations.thread.awaiting")}
                          </span>
                        )}
                      </span>
                    )}
                    {!anchored && (
                      <span className="mt-0.5 block text-micro text-warning">
                        {t("annotations.unanchored")}
                      </span>
                    )}
                  </span>
                </button>
                <span className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 rounded bg-surface-hover group-hover:flex">
                  <button
                    type="button"
                    className={ICON_BUTTON_CLASS}
                    title={t("chat:selection.copy")}
                    aria-label={t("chat:selection.copy")}
                    onClick={() => copy(annotation.id)}
                  >
                    {copiedId === annotation.id ? (
                      <Check size={13} aria-hidden="true" className="text-success" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                  </button>
                  {canCopyToChat && (
                    <button
                      type="button"
                      className={ICON_BUTTON_CLASS}
                      title={t("annotations.copyToChat")}
                      aria-label={t("annotations.copyToChat")}
                      onClick={() => copyToChat([annotation.id])}
                    >
                      <TextCursorInput size={13} aria-hidden="true" />
                    </button>
                  )}
                  {editable && anchored && (
                    <button
                      type="button"
                      className={ICON_BUTTON_CLASS}
                      title={t("annotations.edit")}
                      aria-label={t("annotations.edit")}
                      onClick={() => {
                        setOpen(false);
                        onEdit(annotation.id);
                      }}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                  )}
                  {editable && (
                    <button
                      type="button"
                      className={ICON_BUTTON_CLASS}
                      title={t("annotations.delete")}
                      aria-label={t("annotations.delete")}
                      onClick={() => onDelete(annotation.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </DropdownShell>
  );
}
