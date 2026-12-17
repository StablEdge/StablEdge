import { useEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { HTML_ANNOTATION_COMMENT_MAX_CHARS } from "../../../generated/htmlAnnotationProtocol";
import { useOverlayBrowserAvoidance } from "../../../shared/ui/overlay/browserAvoidance";
import { COMMENT_BOX_WIDTH_PX } from "./constants";
import { commentBoxPosition, type BoxRect } from "./geometry";

export interface CommentBoxProps {
  /** 选中元素在覆盖层里的位置。 */
  anchor: BoxRect;
  /** 覆盖层尺寸，用于贴边夹取。 */
  bounds: { width: number; height: number };
  label: string;
  /** 提交按钮文字；缺省为「添加到对话」。 */
  saveLabel?: string;
  busy: boolean;
  /**
   * 截图中：只从画面上拿掉（visibility），不卸载，文字与光标位置都留着；
   * 结束后把焦点还给输入框（隐藏期间浏览器会把焦点移走）。
   */
  suspended?: boolean;
  /** 评论文字由注释层保存：预览刷新、元素重新绑定时不丢。 */
  comment: string;
  onCommentChange: (comment: string) => void;
  onSave: (comment: string) => void;
  onCancel: () => void;
}

const BUTTON_CLASS = "rounded-md px-2.5 py-1 text-caption transition-colors disabled:opacity-50";

/** 点选元素后的小评论框：Ctrl/⌘+Enter 保存，Esc 由外层统一处理（先关评论框）。 */
export function CommentBox({
  anchor,
  bounds,
  label,
  saveLabel,
  busy,
  suspended = false,
  comment,
  onCommentChange,
  onSave,
  onCancel,
}: CommentBoxProps) {
  const { t } = useTranslation("editor");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  useOverlayBrowserAvoidance(true);
  const wasSuspended = useRef(suspended);
  useEffect(() => {
    if (wasSuspended.current && !suspended) inputRef.current?.focus({ preventScroll: true });
    wasSuspended.current = suspended;
  }, [suspended]);
  const canSave = comment.trim().length > 0 && !busy;
  const save = () => {
    if (canSave) onSave(comment);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };
  const position = commentBoxPosition(anchor, bounds);

  return (
    <div
      role="dialog"
      aria-label={label}
      data-testid="html-annotation-comment"
      className={`absolute z-30 flex flex-col gap-2 rounded-xl border border-line bg-surface-elevated p-2.5 shadow-lg ${
        suspended ? "invisible" : ""
      }`}
      style={{ ...position, width: COMMENT_BOX_WIDTH_PX }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span className="truncate text-micro text-fg-subtle">{label}</span>
      <textarea
        ref={inputRef}
        autoFocus
        value={comment}
        maxLength={HTML_ANNOTATION_COMMENT_MAX_CHARS}
        onChange={(event) => onCommentChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t("htmlAnnotate.commentPlaceholder")}
        rows={3}
        className="block w-full resize-none rounded-lg border border-transparent bg-surface-hover px-2.5 py-1.5 text-body text-fg outline-none placeholder:text-fg-subtle focus:border-line focus:bg-surface"
      />
      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          className={`${BUTTON_CLASS} text-fg-muted hover:bg-surface-hover`}
          onClick={onCancel}
        >
          {t("htmlAnnotate.cancel")}
        </button>
        <button
          type="button"
          disabled={!canSave}
          data-testid="html-annotation-save"
          className={`${BUTTON_CLASS} bg-brand-500 text-on-accent hover:bg-brand-600`}
          onClick={save}
        >
          {saveLabel ?? t("htmlAnnotate.save")}
        </button>
      </div>
    </div>
  );
}
