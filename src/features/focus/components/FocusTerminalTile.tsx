import { useEffect } from "react";
import { SquareTerminal, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { PREVIEW_REFRESH_MS } from "../focusStore";
import { terminalLabel, triggerSummary, type FocusTerminalTarget } from "../focusTerminals";
import { useFocusTerminalStore, type FocusTerminalWatch } from "../focusTerminalStore";

/**
 * 专注栏里的一个终端：缩略图是最近几行文字，开着时每隔 `PREVIEW_REFRESH_MS` 刷一次。
 * 专注中命中过的红框，悬停看最近一次命中；终端关了标「终端已关」。
 */
export function FocusTerminalTile({
  target,
  tileClass,
  active,
  watch,
  lost,
  onRemove,
}: {
  target: FocusTerminalTarget;
  tileClass: string;
  active: boolean;
  watch: FocusTerminalWatch | null;
  /** 没在专注、列表里已经没有这个终端（关了，或重开应用后对不上）。 */
  lost: boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation("chat");
  const preview = useFocusTerminalStore((s) => s.previews[target.shellId]);
  const refreshPreview = useFocusTerminalStore((s) => s.refreshPreview);
  const stopped = watch?.stopped ?? null;
  const broken = lost || stopped !== null;

  useEffect(() => {
    if (broken) return;
    void refreshPreview(target.shellId);
    const timer = window.setInterval(() => void refreshPreview(target.shellId), PREVIEW_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [broken, target.shellId, refreshPreview]);

  const label = terminalLabel(target, t);
  const hit = watch?.lastTrigger ?? null;
  const brokenLabel = lost
    ? t("focus.terminal.lost")
    : stopped
      ? t(`focus.watch.stopped.${stopped.reason}`)
      : null;
  const title = brokenLabel
    ? (stopped?.message ?? brokenLabel)
    : hit
      ? t("focus.terminal.lastHit", { name: label, reason: triggerSummary(hit, t) })
      : label;

  return (
    <div
      title={title}
      className={`group ${tileClass} ${broken || hit ? "border-2 border-danger" : "border-line"}`}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden bg-surface-active">
        {preview && !broken ? (
          <pre className="h-full overflow-hidden whitespace-pre px-1 py-0.5 font-mono text-micro leading-tight text-fg-secondary">
            {preview}
          </pre>
        ) : (
          !brokenLabel && (
            <span className="flex h-full items-center justify-center">
              <SquareTerminal size={14} className="text-fg-subtle" />
            </span>
          )
        )}
        {brokenLabel && (
          <div className="absolute inset-0 flex items-center justify-center gap-1 bg-danger/80 text-on-accent">
            <X size={18} strokeWidth={3} className="shrink-0" />
            <span className="text-micro font-semibold">{brokenLabel}</span>
          </div>
        )}
      </div>
      <div
        className={`flex items-center gap-1 px-1.5 py-0.5 text-micro ${
          broken ? "bg-danger/10 text-danger" : "text-fg-muted"
        }`}
      >
        {active && (
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${broken || hit ? "bg-danger" : "bg-success"}`}
          />
        )}
        <span className="truncate">{label}</span>
      </div>
      {!active && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("focus.bar.removeTarget")}
          className="absolute right-0.5 top-0.5 rounded-full bg-scrim-soft p-0.5 text-on-scrim opacity-0 transition-opacity group-hover:opacity-100"
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}
