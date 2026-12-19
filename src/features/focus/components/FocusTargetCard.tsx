import { Check, Monitor, AppWindow } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { isPortalCandidate, processLabel, type FocusCandidate } from "../focusTargets";
import { useCandidateLabel } from "../useCandidateLabel";

export function FocusTargetCard({
  candidate,
  preview,
  selected,
  onToggle,
}: {
  candidate: FocusCandidate;
  /** `undefined` = 还在取；`null` = 取不到。 */
  preview: string | null | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation("chat");
  const label = useCandidateLabel()(candidate);
  const minimized = candidate.kind === "window" && candidate.info.minimized;
  const size = `${candidate.info.width}×${candidate.info.height}`;
  // 系统弹框选的窗口，有的桌面报的是整块显示器的尺寸，不当窗口尺寸显示。
  const detail = isPortalCandidate(candidate)
    ? candidate.kind === "display" && candidate.info.width > 0
      ? size
      : t("focus.picker.portalDetail")
    : candidate.kind === "window"
      ? processLabel(candidate.info.process_name)
      : size;

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-colors ${
        selected ? "border-brand-500 ring-1 ring-brand-500" : "border-line hover:border-line-strong"
      } bg-surface-elevated`}
    >
      <div className="relative flex aspect-video items-center justify-center bg-surface-active">
        {preview ? (
          <img src={preview} alt="" className="h-full w-full object-contain" draggable={false} />
        ) : (
          <span className="px-3 text-center text-caption text-fg-subtle">
            {minimized
              ? t("focus.picker.minimized")
              : preview === null
                ? t("focus.picker.noPreview")
                : null}
          </span>
        )}
        {selected && (
          <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-brand-500 text-on-accent">
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        {candidate.kind === "window" ? (
          <AppWindow size={14} className="shrink-0 text-fg-muted" />
        ) : (
          <Monitor size={14} className="shrink-0 text-fg-muted" />
        )}
        <span className="min-w-0 flex-1 truncate text-body text-fg" title={label}>
          {label}
        </span>
        {candidate.kind === "display" && candidate.info.primary && (
          <span className="shrink-0 rounded bg-surface-hover px-1.5 text-micro text-fg-muted">
            {t("focus.picker.primary")}
          </span>
        )}
      </div>
      <div className="truncate px-3 pb-2 text-caption text-fg-subtle">{detail}</div>
    </button>
  );
}
