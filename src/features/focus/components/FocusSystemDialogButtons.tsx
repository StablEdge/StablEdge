import { AppWindow, Monitor } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { VisualKind } from "../focusCapabilities";

/**
 * 系统弹框方式（Linux Wayland）下代替屏幕、窗口列表的那段：说明一句，按类别各一个按钮，
 * 点了由系统弹框选，选好的出现在下面的屏幕、窗口分组里。
 */
export function FocusSystemDialogButtons({
  kinds,
  busy,
  failed,
  onPick,
}: {
  kinds: readonly VisualKind[];
  /** 系统框正开着：按钮先不让点。 */
  busy: boolean;
  /** 上一次没选成（不含用户取消）。 */
  failed: boolean;
  onPick: (kind: VisualKind) => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <section className="flex flex-col gap-2">
      <p className="text-caption text-fg-subtle">{t("focus.picker.dialogHint")}</p>
      <div className="flex flex-wrap gap-2">
        {kinds.map((kind) => (
          <button
            key={kind}
            type="button"
            disabled={busy}
            onClick={() => onPick(kind)}
            className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-body text-fg transition-colors hover:border-line-strong hover:bg-surface-hover disabled:opacity-50"
          >
            {kind === "display" ? (
              <Monitor size={14} className="shrink-0 text-fg-muted" />
            ) : (
              <AppWindow size={14} className="shrink-0 text-fg-muted" />
            )}
            {t(kind === "display" ? "focus.picker.pickDisplay" : "focus.picker.pickWindow")}
          </button>
        ))}
      </div>
      {failed && (
        <p role="alert" className="text-caption text-danger">
          {t("focus.picker.dialogFailed")}
        </p>
      )}
    </section>
  );
}
