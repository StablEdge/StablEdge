/**
 * 查看器内的错误条：挂在查看器里、层级随查看器，不会被遮罩盖住。
 * 不自动消失；手动关闭，切换图片或关闭查看器时由 store 清空。
 */
import { useTranslation } from "react-i18next";
import { AlertTriangle, X } from "../../../shared/ui/icons";
import { MEDIA_I18N_NS } from "./mediaViewerConstants";
import { useMediaViewerStore } from "./mediaViewerStore";

const ICON_SIZE = 16;
const BAR_CLASS =
  "pointer-events-auto absolute left-1/2 top-14 z-20 flex w-[min(32rem,calc(100%-2rem))] -translate-x-1/2 items-start gap-3 rounded-xl bg-danger-soft p-3 text-danger shadow-lg";
const DISMISS_CLASS =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-danger transition-colors hover:bg-danger/10";

export function MediaViewerErrorBar() {
  const { t } = useTranslation(MEDIA_I18N_NS);
  const error = useMediaViewerStore((state) => state.error);
  const dismiss = useMediaViewerStore((state) => state.dismissError);
  if (!error) return null;
  return (
    <div role="alert" data-testid="media-viewer-error" className={BAR_CLASS}>
      <AlertTriangle size={ICON_SIZE} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium">{error.title}</div>
        {error.message && (
          <div className="mt-0.5 break-words text-caption text-danger/80">{error.message}</div>
        )}
      </div>
      <button
        type="button"
        className={DISMISS_CLASS}
        onClick={dismiss}
        aria-label={t("mediaViewer.dismissError")}
        title={t("mediaViewer.dismissError")}
      >
        <X size={ICON_SIZE} />
      </button>
    </div>
  );
}
