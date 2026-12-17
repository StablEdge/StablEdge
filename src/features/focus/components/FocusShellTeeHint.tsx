import { useState } from "react";
import { Check, Copy, Info } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { copyText } from "../../../components/Chat/messageText";
import { TEE_COMMANDS } from "../focusFiles";

/** 选择弹窗「日志文件」组下：系统里自己开的终端读不到，让它把输出写进文件再盯文件。 */
export function FocusShellTeeHint() {
  const { t } = useTranslation("chat");
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (text: string) => {
    if (await copyText(text)) setCopied(text);
  };

  return (
    <div className="mt-3 flex gap-2 rounded-lg border border-line bg-surface-elevated px-3 py-2 text-caption text-fg-secondary">
      <Info size={14} className="mt-0.5 shrink-0 text-fg-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p>
          <span className="font-medium text-fg">{t("focus.file.teeTitle")}</span>
          {t("focus.file.teeHint")}
        </p>
        {[
          ["PowerShell", TEE_COMMANDS.powershell],
          ["bash", TEE_COMMANDS.bash],
        ].map(([shell, command]) => (
          <div key={shell} className="flex items-center gap-2">
            <span className="w-20 shrink-0 text-fg-muted">{shell}</span>
            <code className="min-w-0 flex-1 truncate rounded bg-surface-active px-1.5 py-0.5 font-mono text-micro text-fg">
              {command}
            </code>
            <button
              type="button"
              onClick={() => void copy(command)}
              aria-label={t("focus.file.copy")}
              title={copied === command ? t("focus.file.copied") : t("focus.file.copy")}
              className="shrink-0 rounded p-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
            >
              {copied === command ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
        ))}
        <p className="text-fg-subtle">{t("focus.file.teeExec")}</p>
      </div>
    </div>
  );
}
