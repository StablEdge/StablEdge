import { useTranslation } from "react-i18next";
import { Loader2 } from "../../../shared/ui/icons";
import { formatBytes } from "../../../shared/format/bytes";
import { logger } from "../../../platform/log";
import { openWithSystem } from "../../open-with/openWith";
import { saveMediaAs } from "./mediaActions";
import { MEDIA_FAILURE_KIND, MEDIA_I18N_NS, MEDIA_VIDEO_MAX_BYTES } from "./mediaViewerConstants";
import { runThenCloseOrReport } from "./runThenClose";
import type { MediaItem } from "./mediaViewerTypes";
import type { VideoSourceState } from "./useVideoBlobUrl";

const HINT_BUTTON_CLASS =
  "rounded-lg px-3 py-1.5 text-body transition-colors bg-on-scrim/10 text-on-scrim hover:bg-on-scrim/20";
const HINT_PRIMARY_CLASS =
  "rounded-lg px-3 py-1.5 text-body transition-colors bg-brand-600 text-on-accent hover:bg-brand-700";
const LOADER_SIZE = 28;

/** 超过应用内播放上限：用系统播放器打开 / 另存为… / 取消（Q4）。 */
function TooLargeHint({
  item,
  size,
  onClose,
}: {
  item: MediaItem;
  size: number;
  onClose: () => void;
}) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  const openSystem = async () => {
    const path = item.path;
    if (!path) return;
    const opened = await runThenCloseOrReport(() => openWithSystem(path), onClose, {
      kind: MEDIA_FAILURE_KIND.OPEN,
      title: t("mediaViewer.openFailed"),
      falseResultMessage: t("mediaViewer.openFailed"),
    });
    if (!opened) logger.warn("[media-viewer] 系统播放器打开失败", path);
  };
  return (
    <div
      role="alertdialog"
      aria-label={t("mediaViewer.videoTooLarge.title")}
      className="max-w-md rounded-xl bg-scrim-soft p-5 text-on-scrim shadow-2xl"
    >
      <div className="mb-1.5 text-body font-semibold">{t("mediaViewer.videoTooLarge.title")}</div>
      <p className="text-body text-on-scrim/80">
        {t("mediaViewer.videoTooLarge.message", {
          size: formatBytes(size),
          limit: formatBytes(MEDIA_VIDEO_MAX_BYTES),
        })}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={HINT_BUTTON_CLASS} onClick={onClose}>
          {t("mediaViewer.videoTooLarge.cancel")}
        </button>
        <button type="button" className={HINT_BUTTON_CLASS} onClick={() => void saveMediaAs(item)}>
          {t("mediaViewer.videoTooLarge.saveAs")}
        </button>
        <button type="button" className={HINT_PRIMARY_CLASS} onClick={() => void openSystem()}>
          {t("mediaViewer.videoTooLarge.openSystem")}
        </button>
      </div>
    </div>
  );
}

/** 视频：原生 `<video controls>`，不画缩放浮条，不参与左右切换（Q3）。 */
export function MediaVideoStage({
  item,
  source,
  onClose,
}: {
  item: MediaItem;
  source: VideoSourceState;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  switch (source.status) {
    case "ready":
      return (
        <video
          src={source.url}
          controls
          autoPlay
          className="max-h-full max-w-full shadow-2xl"
          aria-label={item.name}
          data-testid="media-viewer-video"
        />
      );
    case "tooLarge":
      return <TooLargeHint item={item} size={source.size} onClose={onClose} />;
    case "failed":
      return <span className="text-body text-on-scrim/70">{t("file.loadFailed")}</span>;
    default:
      return <Loader2 size={LOADER_SIZE} className="animate-spin text-on-scrim/80" />;
  }
}
