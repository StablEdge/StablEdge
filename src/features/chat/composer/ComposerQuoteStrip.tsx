/** 输入框里「引用消息」那一条：左侧竖线 + 最多三行原文 + 清除按钮。从 ChatComposer 抽出。 */
import { useTranslation } from "react-i18next";
import { X } from "../../../shared/ui/icons";

const CLEAR_ICON_SIZE = 13;

export function ComposerQuoteStrip({ text, onClear }: { text: string; onClear?: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <div className="mb-2 flex items-start gap-2 rounded-chat-control bg-chat-inset py-2 pl-3 pr-2 text-caption text-fg-muted">
      <div className="min-w-0 flex-1 max-h-[3.2em] overflow-hidden whitespace-pre-wrap border-l-2 border-fg-subtle pl-2.5">
        {text}
      </div>
      <button
        type="button"
        onClick={onClear}
        className="shrink-0 rounded-chat-control p-0.5 text-fg-subtle hover:text-fg hover:bg-chat-block transition-colors"
        title={t("composer.clearQuote")}
        aria-label={t("composer.clearQuote")}
      >
        <X size={CLEAR_ICON_SIZE} />
      </button>
    </div>
  );
}
