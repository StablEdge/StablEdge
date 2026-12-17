import type { DownloadEvent } from "../../platform/updater";
import type { UpdateProgress } from "./updateTypes";

const PERCENT_COMPLETE = 100;

/** 把 updater 的下载事件累计成进度；服务端没给总长度时百分比为 null。 */
export function progressFromEvent(
  event: DownloadEvent,
  previous: UpdateProgress | null,
): UpdateProgress {
  if (event.event === "Started") {
    return {
      downloadedBytes: 0,
      totalBytes: event.data.contentLength ?? null,
      percent: event.data.contentLength ? 0 : null,
    };
  }
  if (event.event === "Finished") {
    const totalBytes = previous?.totalBytes ?? null;
    return {
      downloadedBytes: totalBytes ?? previous?.downloadedBytes ?? 0,
      totalBytes,
      percent: totalBytes ? PERCENT_COMPLETE : null,
    };
  }
  const downloadedBytes = (previous?.downloadedBytes ?? 0) + event.data.chunkLength;
  const totalBytes = previous?.totalBytes ?? null;
  return {
    downloadedBytes,
    totalBytes,
    percent: totalBytes
      ? Math.min(PERCENT_COMPLETE, Math.round((downloadedBytes / totalBytes) * PERCENT_COMPLETE))
      : null,
  };
}
