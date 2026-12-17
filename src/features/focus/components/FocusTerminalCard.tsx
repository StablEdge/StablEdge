import { Check, SquareTerminal } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { TerminalSessionInfo } from "../../../generated/commands";
import type { FocusTerminalTarget } from "../focusTerminals";

/** 选择弹窗里的终端：缩略图是最近几行文字，不是截图。 */
export function FocusTerminalCard({
  info,
  target,
  preview,
  selected,
  onToggle,
}: {
  info: TerminalSessionInfo;
  target: FocusTerminalTarget;
  preview: string | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("chat");
  const badge =
    info.owner === "agent"
      ? t("focus.terminal.agentOwned")
      : info.kind === "ssh"
        ? "SSH"
        : t("focus.terminal.local");
  const detail = [info.cwd, target.exitCodeSupported ? t("focus.terminal.exitCodeSupported") : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-colors ${
        selected ? "border-brand-500 ring-1 ring-brand-500" : "border-line hover:border-line-strong"
      } bg-surface-elevated`}
    >
      <div className="relative aspect-video overflow-hidden bg-surface-active">
        {preview ? (
          <pre className="h-full overflow-hidden whitespace-pre px-2.5 py-2 font-mono text-micro text-fg-secondary">
            {preview}
          </pre>
        ) : (
          <span className="flex h-full items-center justify-center text-caption text-fg-subtle">
            {t("focus.terminal.noOutput")}
          </span>
        )}
        {selected && (
          <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-brand-500 text-on-accent">
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        <SquareTerminal size={14} className="shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 truncate text-body text-fg" title={target.label}>
          {target.label}
        </span>
        <span className="shrink-0 rounded bg-surface-hover px-1.5 text-micro text-fg-muted">
          {badge}
        </span>
      </div>
      <div className="truncate px-3 pb-2 text-caption text-fg-subtle" title={detail}>
        {detail}
      </div>
    </button>
  );
}
