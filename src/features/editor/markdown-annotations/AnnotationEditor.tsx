import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, TextCursorInput, Trash2 } from "../../../shared/ui/icons";
import { DropdownShell, type PointerAnchor } from "../../../shared/ui/overlay";
import type { ComposerContent } from "../../chat/composerContent";
import { ComposerTargetChoices } from "../../chat/ComposerTargetChoices";
import { useCopyToComposer } from "../../chat/composerTargets";
import { isAwaitingReply, type MarkdownAnnotation } from "./annotationFormat";
import { AnnotationThread } from "./AnnotationThread";
import { ANNOTATION_COLORS, COPIED_FEEDBACK_MS, type AnnotationColor } from "./constants";
import { ColorSwatch } from "./ColorSwatch";
import { localizeModKeyText } from "../../../i18n/modKey";

export interface AnnotationEditorProps {
  annotation: MarkdownAnnotation;
  anchor: PointerAnchor;
  editable: boolean;
  /** 备注 → 复制到剪贴板的文字（带出处）。 */
  toChatText: (annotation: MarkdownAnnotation) => string;
  /** 备注 → 写进输入框的内容（原文落成行范围引用块）。 */
  toChatContent: (annotation: MarkdownAnnotation) => ComposerContent;
  onSave: (patch: { note: string; color: AnnotationColor }) => void;
  /** 在 Agent 回复下继续追问；只写进标注，什么时候发给 Agent 由底部按钮决定。 */
  onFollowUp: (text: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

const ICON_BUTTON_CLASS =
  "flex h-7 w-7 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg";

function IconButton(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      onClick={props.onClick}
      className={`${ICON_BUTTON_CLASS} ${props.danger ? "hover:!text-danger" : ""}`}
    >
      {props.children}
    </button>
  );
}

/**
 * 单条备注的编辑弹层：原文摘录（左侧色条随所选颜色变化）、备注输入框，
 * 底栏左边选颜色，右边复制 / 复制到对话 / 删除 / 保存。只读预览里只能看和复制。
 */
export function AnnotationEditor({
  annotation,
  anchor,
  editable,
  toChatText,
  toChatContent,
  onSave,
  onFollowUp,
  onDelete,
  onClose,
}: AnnotationEditorProps) {
  const { t } = useTranslation("editor");
  const [note, setNote] = useState(annotation.note);
  const [color, setColor] = useState<AnnotationColor>(annotation.color);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  const dirty = note !== annotation.note || color !== annotation.color;
  // 复制的是输入框里正在写的内容，不必先保存。
  const draftRef = useRef(annotation);
  draftRef.current = { ...annotation, note: note.trim(), color };
  const getChatText = useCallback(() => toChatText(draftRef.current), [toChatText]);
  const getChatContent = useCallback(() => toChatContent(draftRef.current), [toChatContent]);
  const composer = useCopyToComposer(getChatContent, onClose);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const save = () => {
    if (dirty) onSave({ note: note.trim(), color });
    onClose();
  };
  const copy = () => {
    void navigator.clipboard.writeText(getChatText());
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };

  return (
    <DropdownShell
      open
      role="dialog"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={anchor}
      placement="bottom"
      className="w-[21.25rem] overflow-hidden rounded-xl border border-line bg-surface-elevated text-body shadow-lg"
      floatingProps={{ "data-testid": "annotation-editor" }}
    >
      <div className="flex gap-2.5 px-3.5 pb-2.5 pt-3">
        <span
          aria-hidden="true"
          data-color={color}
          className="sd-annotation-swatch w-[3px] shrink-0 rounded-full"
        />
        <p className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words text-caption leading-relaxed text-fg-muted">
          {annotation.quote.trim()}
        </p>
      </div>
      <div className="px-3">
        {editable ? (
          <textarea
            autoFocus
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={localizeModKeyText(t("annotations.notePlaceholder"))}
            rows={3}
            className="block w-full resize-none rounded-lg border border-transparent bg-surface-hover px-3 py-2 text-body leading-relaxed text-fg outline-none transition-colors placeholder:text-fg-subtle focus:border-line focus:bg-surface"
          />
        ) : (
          <p className="whitespace-pre-wrap rounded-lg bg-surface-hover px-3 py-2 text-body leading-relaxed text-fg">
            {annotation.note || t("annotations.noNote")}
          </p>
        )}
      </div>
      <AnnotationThread
        replies={annotation.replies}
        awaiting={isAwaitingReply(annotation)}
        onFollowUp={editable ? onFollowUp : undefined}
      />
      {composer.choosing ? (
        <div className="mt-2 border-t border-line p-1.5">
          <ComposerTargetChoices
            layout="list"
            targets={composer.targets}
            onPick={composer.pick}
            onCancel={composer.cancel}
          />
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-0.5 border-t border-line px-2 py-1.5">
          {editable &&
            ANNOTATION_COLORS.map((item) => (
              <ColorSwatch
                key={item}
                color={item}
                label={t(`annotations.color.${item}`)}
                selected={item === color}
                onClick={() => setColor(item)}
              />
            ))}
          <span className="flex-1" />
          <IconButton
            label={copied ? t("chat:selection.copied") : t("chat:selection.copy")}
            onClick={copy}
          >
            {copied ? <Check size={15} className="text-success" /> : <Copy size={15} />}
          </IconButton>
          {composer.targets.length > 0 && (
            <IconButton label={t("annotations.copyToChat")} onClick={() => composer.start()}>
              <TextCursorInput size={15} />
            </IconButton>
          )}
          {editable && (
            <IconButton label={t("annotations.delete")} onClick={onDelete} danger>
              <Trash2 size={15} />
            </IconButton>
          )}
          {editable && (
            <button
              type="button"
              className="ml-1 h-7 rounded-lg bg-fg px-3 text-caption font-medium text-surface transition-opacity hover:opacity-90"
              onClick={save}
            >
              {t("annotations.save")}
            </button>
          )}
        </div>
      )}
    </DropdownShell>
  );
}
