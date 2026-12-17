import { useState } from "react";
import { Check, Copy } from "../../shared/ui/icons";
import { CHAT_BUTTON_SOFT_CLASS } from "./remoteControlStyles";

export interface CopyableTemplateProps {
  title: string;
  hint: string;
  copyLabel: string;
  copiedLabel: string;
  text: string;
}

/** 向导左栏里「一段可以整块复制到开放平台后台的模板」：飞书权限 JSON、Slack 清单等。 */
export function CopyableTemplate({
  title,
  hint,
  copyLabel,
  copiedLabel,
  text,
}: CopyableTemplateProps) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="mt-3 overflow-hidden rounded-chat-control bg-chat-inset">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <div className="min-w-0">
          <p className="text-caption font-medium text-fg">{title}</p>
          <p className="text-micro text-fg-muted">{hint}</p>
        </div>
        <button
          type="button"
          onClick={() => void copy()}
          className={`shrink-0 ${CHAT_BUTTON_SOFT_CLASS}`}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? copiedLabel : copyLabel}
        </button>
      </div>
      <pre className="max-h-36 overflow-auto whitespace-pre px-3 pb-3 font-mono text-micro leading-relaxed text-fg-muted">
        {text}
      </pre>
    </div>
  );
}
