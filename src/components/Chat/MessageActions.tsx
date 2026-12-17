import { useTranslation } from "react-i18next";
import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import {
  CopyMessageButton,
  MESSAGE_ACTION_BUTTON_CLASS,
  MESSAGE_ACTION_ICON_SIZE,
} from "./CopyMessageButton";

interface MessageActionsProps {
  text: string;
  onQuote?: (text: string) => void;
  /** 从本回合分叉出新对话；缺省时不显示按钮。 */
  onFork?: () => void;
}

export function MessageActions({ text, onQuote, onFork }: MessageActionsProps) {
  const { t } = useTranslation("chat");
  const cleanText = text.trim();
  const disabled = !cleanText;

  return (
    <div className="flex items-center gap-1 opacity-0 group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 transition-opacity">
      <CopyMessageButton text={cleanText} />
      <button
        type="button"
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          if (!disabled) onQuote?.(cleanText);
        }}
        className={MESSAGE_ACTION_BUTTON_CLASS}
        title={t("actions.quote")}
        aria-label={t("actions.quote")}
      >
        <SlotIcon slot={ICON_SLOT.MESSAGE_QUOTE} size={MESSAGE_ACTION_ICON_SIZE} />
      </button>
      {onFork ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onFork();
          }}
          className={MESSAGE_ACTION_BUTTON_CLASS}
          title={t("actions.fork")}
          aria-label={t("actions.fork")}
          data-testid="message-action-fork"
        >
          <SlotIcon slot={ICON_SLOT.MESSAGE_FORK} size={MESSAGE_ACTION_ICON_SIZE} />
        </button>
      ) : null}
    </div>
  );
}
