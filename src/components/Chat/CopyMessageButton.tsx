import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { copyText } from "./messageText";

/** 消息操作图标按钮的样式（助手消息操作行与用户气泡共用，保证两边一致）。 */
export const MESSAGE_ACTION_BUTTON_CLASS =
  "inline-flex items-center justify-center w-6 h-6 rounded-md text-fg-subtle hover:text-fg-muted hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors";
/** 消息操作图标尺寸。 */
export const MESSAGE_ACTION_ICON_SIZE = 13;
/** 「已复制」反馈停留时长。 */
const COPIED_FEEDBACK_MS = 1200;

interface CopyMessageButtonProps {
  /** 要复制的文本；首尾空白会去掉，为空时按钮禁用。 */
  text: string;
  testId?: string;
}

/** 复制整条消息文本的图标按钮；复制成功后短暂显示「已复制」。 */
export function CopyMessageButton({ text, testId }: CopyMessageButtonProps) {
  const { t } = useTranslation("chat");
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const cleanText = text.trim();
  const disabled = !cleanText;

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = useCallback(async () => {
    if (disabled) return;
    const ok = await copyText(cleanText);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  }, [cleanText, disabled]);

  const label = copied ? t("actions.copied") : t("actions.copy");

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        void handleCopy();
      }}
      className={MESSAGE_ACTION_BUTTON_CLASS}
      title={label}
      aria-label={label}
      data-testid={testId}
    >
      {copied ? (
        <SlotIcon slot={ICON_SLOT.MESSAGE_COPIED} size={MESSAGE_ACTION_ICON_SIZE} />
      ) : (
        <SlotIcon slot={ICON_SLOT.MESSAGE_COPY} size={MESSAGE_ACTION_ICON_SIZE} />
      )}
    </button>
  );
}
