/**
 * 工具图片网格的缩略图来源（0045）。
 *
 * 先走宿主 `fs_read_image_thumbnail`（缩到长边 512、不把原图塞进对话 DOM）。
 * 宿主只解码 png / jpeg，其余格式原样回传有体积上限，读不了时返回空串而不报错；
 * 生图结果最大 20 MiB、可能是 webp / gif，于是会出现「文件能打开、缩略图却加载失败」。
 * 宿主给空串或报错时改读原图（与查看器同一条 `fs_read_as_data_url`），浏览器自己解码；
 * 原图也读不到，或浏览器解码失败（`<img>` 的 error 事件调 `markFailed`）才算失败。
 *
 * 一组图片的状态放在同一个 hook 里：网格要按整体结果决定版式（失败的不占格子、合成一行提示）。
 *
 * `reloadKey` 变了只重读失败的图：工具还在跑时卡片就按入参路径预览，文件可能还没落盘（同批
 * 先生成再 view_image），第一次读失败后一直卡在「无法加载」，点开查看器却能看。已就绪的不重置，免得闪。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { getLocalFileUrl } from "../../../utils/localFileUrl";

export type ToolImageThumbState =
  | { status: "loading" }
  | { status: "ready"; src: string }
  | { status: "failed" };

async function readThumbnail(path: string): Promise<string> {
  try {
    const result = await invokeCmd(CMD.FS_READ_IMAGE_THUMBNAIL, { path });
    if (result.thumbnail_data_url) return result.thumbnail_data_url;
  } catch {
    // 缩略图是 best-effort：失败照样回退到原图。
  }
  return getLocalFileUrl(path);
}

const THUMB_LOADING: ToolImageThumbState = { status: "loading" };
const THUMB_FAILED: ToolImageThumbState = { status: "failed" };

export type ToolImageThumbs = {
  /** 某张图的当前状态；还没有结果时是 loading。 */
  thumbOf: (path: string) => ToolImageThumbState;
  /** `<img>` 解码失败时调用，把这张图改成失败。 */
  markFailed: (path: string) => void;
};

type SetThumbs = (
  update: (prev: Record<string, ToolImageThumbState>) => Record<string, ToolImageThumbState>,
) => void;

function readAll(list: string[], setThumbs: SetThumbs, isActive: () => boolean): void {
  for (const path of list) {
    readThumbnail(path)
      .then((src) => {
        if (!isActive()) return;
        const next: ToolImageThumbState = src ? { status: "ready", src } : THUMB_FAILED;
        setThumbs((prev) => ({ ...prev, [path]: next }));
      })
      .catch(() => {
        if (isActive()) setThumbs((prev) => ({ ...prev, [path]: THUMB_FAILED }));
      });
  }
}

export function useToolImageThumbs(paths: string[], reloadKey?: unknown): ToolImageThumbs {
  const [thumbs, setThumbs] = useState<Record<string, ToolImageThumbState>>({});
  // 按内容而不是数组引用重读：调用方每次渲染都可能传新数组。
  const pathsKey = JSON.stringify(paths);
  const thumbsRef = useRef(thumbs);
  const reloadRef = useRef(reloadKey);

  useEffect(() => {
    thumbsRef.current = thumbs;
  }, [thumbs]);

  useEffect(() => {
    let active = true;
    setThumbs({});
    readAll(JSON.parse(pathsKey) as string[], setThumbs, () => active);
    return () => {
      active = false;
    };
  }, [pathsKey]);

  useEffect(() => {
    if (Object.is(reloadRef.current, reloadKey)) return;
    reloadRef.current = reloadKey;
    const list = JSON.parse(pathsKey) as string[];
    const failed = list.filter((path) => thumbsRef.current[path]?.status === "failed");
    if (failed.length === 0) return;
    let active = true;
    setThumbs((prev) => {
      const next = { ...prev };
      for (const path of failed) next[path] = THUMB_LOADING;
      return next;
    });
    readAll(failed, setThumbs, () => active);
    return () => {
      active = false;
    };
  }, [pathsKey, reloadKey]);

  const markFailed = useCallback((path: string) => {
    setThumbs((prev) => ({ ...prev, [path]: THUMB_FAILED }));
  }, []);
  const thumbOf = useCallback((path: string) => thumbs[path] ?? THUMB_LOADING, [thumbs]);

  return { thumbOf, markFailed };
}
