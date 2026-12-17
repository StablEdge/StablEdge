import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Maximize2 } from "./icons";
import { ActionButton } from "./ActionButton";
import { ACTION_BUTTON_VARIANT } from "./actionButtonConstants";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "./AppModal";
import { ICON_BUTTON_CLASS } from "./fieldControlStyles";
import { isSubmitKey, limitCountKey, measureText, type TextLimit } from "./textLimit";

const EXPAND_ICON_SIZE = 14;
const DIALOG_TEXTAREA_CLASS =
  "h-full min-h-0 w-full flex-1 resize-none rounded-chat-control bg-chat-field px-3 py-2 text-body text-fg outline-none transition-colors placeholder:text-fg-subtle focus:bg-chat-field-focus";

/** 「已用 / 上限」计数；超限变红。多行框下方与展开弹窗底部共用。 */
export function TextLimitCount({
  value,
  limit,
  className,
}: {
  value: string;
  limit: TextLimit;
  className?: string;
}) {
  const { t } = useTranslation("common");
  const used = measureText(value, limit.unit);
  return (
    <span
      data-testid="text-limit-count"
      className={`shrink-0 tabular-nums ${used > limit.max ? "text-danger" : "text-fg-subtle"} ${
        className ?? ""
      }`}
    >
      {t(limitCountKey(limit.unit), { used, max: limit.max })}
    </span>
  );
}

export interface ExpandEditDialogProps {
  title: string;
  initialValue: string;
  /** 「确定」：只把内容交回调用方的草稿，不直接保存。 */
  onApply: (value: string) => void;
  onCancel: () => void;
  limit?: TextLimit;
  readOnly?: boolean;
  monospace?: boolean;
  placeholder?: string;
}

/**
 * 「展开编辑」大弹窗（AppModal workspace 档，900×640）：底部显示计数，「取消」「确定」。
 * Esc 与右上角关闭都等于取消；Ctrl+Enter（Mac 上 Cmd+Enter）等于确定。
 * 只读时只看不改，底部只有「关闭」。
 */
export function ExpandEditDialog({
  title,
  initialValue,
  onApply,
  onCancel,
  limit,
  readOnly = false,
  monospace = false,
  placeholder,
}: ExpandEditDialogProps) {
  const { t } = useTranslation("common");
  const [draft, setDraft] = useState(initialValue);
  const apply = () => (readOnly ? onCancel() : onApply(draft));

  return (
    <AppModal variant="workspace" onClose={onCancel}>
      <AppModalHeader title={title} closeLabel={t("action.cancel")} />
      <AppModalBody scrollable={false} padded={false} className="flex flex-col px-5 pb-1">
        <textarea
          autoFocus
          value={draft}
          readOnly={readOnly}
          aria-label={title}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (!isSubmitKey(event)) return;
            // 弹窗经 portal 挂在 body 上，但合成事件仍沿组件树冒到外层框，拦住免得外层再执行一次。
            event.preventDefault();
            event.stopPropagation();
            apply();
          }}
          className={`${DIALOG_TEXTAREA_CLASS} ${monospace ? "font-mono" : ""}`}
        />
      </AppModalBody>
      <AppModalFooter align="between">
        <span className="flex min-w-0 items-center gap-3 text-caption text-fg-subtle">
          {!readOnly && <span className="truncate">{t("textInput.dialogHint")}</span>}
          {limit && <TextLimitCount value={draft} limit={limit} />}
        </span>
        <span className="flex shrink-0 gap-2">
          {readOnly ? (
            <ActionButton onClick={onCancel}>{t("textInput.close")}</ActionButton>
          ) : (
            <>
              <ActionButton variant={ACTION_BUTTON_VARIANT.GHOST} onClick={onCancel}>
                {t("action.cancel")}
              </ActionButton>
              <ActionButton variant={ACTION_BUTTON_VARIANT.PRIMARY} onClick={apply}>
                {t("action.confirm")}
              </ActionButton>
            </>
          )}
        </span>
      </AppModalFooter>
    </AppModal>
  );
}

export interface ExpandEditButtonProps extends Omit<
  ExpandEditDialogProps,
  "initialValue" | "onCancel"
> {
  /** 打开时带进弹窗的当前内容。 */
  value: string;
  disabled?: boolean;
  className?: string;
}

/** 多行框右上角的「展开编辑」小按钮，自带弹窗。 */
export function ExpandEditButton({
  value,
  disabled,
  className,
  onApply,
  ...dialog
}: ExpandEditButtonProps) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const label = t("textInput.expand");
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={`${ICON_BUTTON_CLASS} ${className ?? ""}`}
      >
        <Maximize2 size={EXPAND_ICON_SIZE} aria-hidden="true" />
      </button>
      {open && (
        <ExpandEditDialog
          {...dialog}
          initialValue={value}
          onCancel={() => setOpen(false)}
          onApply={(next) => {
            onApply(next);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
