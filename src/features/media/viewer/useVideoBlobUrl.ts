/**
 * 视频数据通道（方案 §3）：先 stat 取大小，超过上限不读；否则整份读成 data URL
 * 再转 blob URL 播放（资源协议不支持 Range，直接给 URL 会让宿主 CPU 常驻偏高），卸载时释放。
 */
import { useEffect, useState } from "react";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { MEDIA_VIDEO_MAX_BYTES } from "./mediaViewerConstants";
import { dataUrlToBlob } from "./pngEncode";

export type VideoSourceState =
  | { status: "loading"; size: number | null }
  | { status: "ready"; url: string; size: number }
  | { status: "tooLarge"; size: number }
  | { status: "failed"; size: number | null };

export function exceedsInlineLimit(size: number): boolean {
  return size > MEDIA_VIDEO_MAX_BYTES;
}

export function useVideoBlobUrl(path: string | undefined): VideoSourceState {
  const [state, setState] = useState<VideoSourceState>({ status: "loading", size: null });

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    setState({ status: "loading", size: null });
    if (!path) {
      setState({ status: "failed", size: null });
      return undefined;
    }
    void (async () => {
      let size: number | null = null;
      try {
        size = (await invokeCmd(CMD.FS_STAT, { path })).size;
        if (!active) return;
        if (exceedsInlineLimit(size)) {
          setState({ status: "tooLarge", size });
          return;
        }
        setState({ status: "loading", size });
        const dataUrl = await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path });
        if (!active) return;
        url = URL.createObjectURL(dataUrlToBlob(dataUrl));
        setState({ status: "ready", url, size });
      } catch (error) {
        logger.warn("[media-viewer] 视频读取失败", path, error);
        if (active) setState({ status: "failed", size });
      }
    })();
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);

  return state;
}
