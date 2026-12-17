import { useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { Check, Copy } from "../../../shared/ui/icons";
import { copyText } from "../messageText";

const COPIED_FEEDBACK_MS = 1500;

/** 已作答 / 失效的卡片照样能复制，所以不跟随选项的 `disabled`。 */
export function OptionCopyButton({ text, t }: { text: string; t: TFunction<"chat"> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = copied ? t("question.optionCopied") : t("question.copyOption");
  return (
    <button
      type="button"
      onClick={() => void copyText(text).then(setCopied)}
      title={label}
      aria-label={label}
      data-testid="question-option-copy"
      className="absolute top-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-chat-control text-fg-subtle transition-colors hover:bg-chat-hover hover:text-fg"
    >
      {copied ? <Check size={14} className="text-fg-secondary" /> : <Copy size={14} />}
    </button>
  );
}

export function OptionMark({ checked, multiple }: { checked: boolean; multiple?: boolean }) {
  if (multiple) {
    return (
      <span
        aria-hidden="true"
        className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-chat-tag border transition-colors ${
          checked
            ? "border-chat-selected-fg bg-chat-selected-fg text-on-accent"
            : "border-line-strong"
        }`}
      >
        {checked && <Check size={11} strokeWidth={3} />}
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
        checked ? "border-chat-selected-fg" : "border-line-strong"
      }`}
    >
      {checked && <span className="h-2 w-2 rounded-full bg-chat-selected-fg" />}
    </span>
  );
}
