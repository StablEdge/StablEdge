import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

const SCROLL_TO_BOTTOM_ICON_SIZE = 20;

/** 消息列表右下角的「回到底部」按钮（样式见 index.css `.sd-scrollBtn`）；显隐由列表决定。 */
export function ChatScrollToBottomButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <button
      className="sd-scrollBtn"
      onClick={onClick}
      title={t("message.scrollToBottom")}
      type="button"
    >
      <SlotIcon slot={ICON_SLOT.CHAT_SCROLL_TO_BOTTOM} size={SCROLL_TO_BOTTOM_ICON_SIZE} />
    </button>
  );
}
