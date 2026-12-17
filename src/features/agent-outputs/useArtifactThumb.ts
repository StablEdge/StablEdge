/**
 * 产物卡的路径解析与缩略图（产物卡方案 C，设计稿说明 §3）。
 *
 * 1. 一律先 `agent_output_resolve` 拿绝对路径（宿主按对话工作区校验归属）；resolve 失败就是
 *    「文件已不在原位置」，什么也不读。**绝不绕过 resolve 直接拿 storedPath 去读。**
 * 2. 图片走宿主 `fs_read_image_thumbnail`（长边 ≤ 512）。宿主返回空串时：
 *    远程（SSH）工作区不回退；文件 ≤ 5 MB 才回退 `fs_read_as_data_url` 交给浏览器解码；
 *    更大的显示图标加「图片较大，点开查看」。（与工具图片网格不同，那里不限大小回退。）
 * 3. 进视口（rootMargin 300px）才排队读，最多同时 3 个，卸载后结果丢弃不落到组件上。
 * 4. 结果进模块级 LRU（见 `artifactPreviewCache`）。
 */
import { useCallback, useEffect, useState } from "react";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { isRemoteWorkspacePath } from "../../stores/remoteWorkspacePath";
import { ARTIFACT_KIND, artifactKindOf } from "./artifactKind";
import { resolveArtifactPath } from "./artifactPath";
import {
  artifactPreviewKey,
  readArtifactPreviewCache,
  runArtifactPreviewTask,
  writeArtifactPreviewCache,
} from "./artifactPreviewCache";
import type { ArtifactItem } from "./types";

/** 宿主出不了缩略图时，原图不超过这么大才回退读原图。 */
export const ARTIFACT_THUMB_FALLBACK_MAX_BYTES = 5 * 1024 * 1024;
/** 回退读到的原图 Data URL 超过这么长就不进缓存，免得 64 条把内存撑大。 */
export const ARTIFACT_THUMB_CACHE_MAX_CHARS = 1024 * 1024;
export const ARTIFACT_THUMB_ROOT_MARGIN = "300px";

export const ARTIFACT_THUMB_STATUS = {
  /** 还没进视口，或在排队 / 读取中。 */
  PENDING: "pending",
  /** resolve 失败：文件被移走、删掉或不在工作区里。 */
  MISSING: "missing",
  READY: "ready",
  /** 宿主出不了缩略图且原图超过 5 MB。 */
  TOO_LARGE: "tooLarge",
  /** 已解析；不是图片，或图片读不到（远程、解码失败），显示类型图标。 */
  NO_THUMB: "noThumb",
} as const;

export type ArtifactThumbState =
  | { status: typeof ARTIFACT_THUMB_STATUS.PENDING }
  | { status: typeof ARTIFACT_THUMB_STATUS.MISSING }
  | { status: typeof ARTIFACT_THUMB_STATUS.READY; path: string; src: string }
  | { status: typeof ARTIFACT_THUMB_STATUS.TOO_LARGE; path: string }
  | { status: typeof ARTIFACT_THUMB_STATUS.NO_THUMB; path: string };

export type ArtifactPreviewSource = Pick<
  ArtifactItem,
  "fileName" | "storedPath" | "threadId" | "fileSize" | "createdAt"
>;

const PENDING: ArtifactThumbState = { status: ARTIFACT_THUMB_STATUS.PENDING };
const MISSING: ArtifactThumbState = { status: ARTIFACT_THUMB_STATUS.MISSING };

async function readHostThumbnail(path: string): Promise<string> {
  try {
    const result = await invokeCmd(CMD.FS_READ_IMAGE_THUMBNAIL, { path });
    return result.thumbnail_data_url || "";
  } catch {
    return "";
  }
}

async function readOriginal(path: string): Promise<string> {
  try {
    return (await invokeCmd(CMD.FS_READ_AS_DATA_URL, { path })) || "";
  } catch {
    return "";
  }
}

/**
 * 解析路径并（对图片）读缩略图；不抛错。导出给单测。
 * resolve 回来时已取消（卡片卸载）就不再读图。
 */
export async function loadArtifactThumb(
  item: ArtifactPreviewSource,
  isCancelled: () => boolean = () => false,
): Promise<ArtifactThumbState> {
  let path: string;
  try {
    path = await resolveArtifactPath(item);
  } catch {
    return MISSING;
  }
  if (!path) return MISSING;
  if (isCancelled()) return PENDING;
  if (artifactKindOf(item.fileName).kind !== ARTIFACT_KIND.IMAGE) {
    return { status: ARTIFACT_THUMB_STATUS.NO_THUMB, path };
  }
  const key = artifactPreviewKey(path, item);
  const cached = readArtifactPreviewCache(key)?.thumb;
  if (cached) return { status: ARTIFACT_THUMB_STATUS.READY, path, src: cached };

  let src = await readHostThumbnail(path);
  if (!src) {
    if (isRemoteWorkspacePath(path)) return { status: ARTIFACT_THUMB_STATUS.NO_THUMB, path };
    if (item.fileSize > ARTIFACT_THUMB_FALLBACK_MAX_BYTES) {
      return { status: ARTIFACT_THUMB_STATUS.TOO_LARGE, path };
    }
    src = await readOriginal(path);
  }
  if (!src) return { status: ARTIFACT_THUMB_STATUS.NO_THUMB, path };
  if (src.length <= ARTIFACT_THUMB_CACHE_MAX_CHARS) writeArtifactPreviewCache(key, { thumb: src });
  return { status: ARTIFACT_THUMB_STATUS.READY, path, src };
}

/**
 * 元素进入视口（含 rootMargin）后变 true，之后不再变回。
 * 没有 IntersectionObserver 的环境（测试 / 老内核）直接当作可见。
 */
export function useNearViewport<T extends Element>(): [(node: T | null) => void, boolean] {
  const [node, setNode] = useState<T | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setNear(true);
        observer.disconnect();
      },
      { rootMargin: ARTIFACT_THUMB_ROOT_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, near]);
  return [setNode, near];
}

export interface ArtifactThumb {
  /** 挂到卡片 / 小块的根元素上，用来判断是否进了视口。 */
  ref: (node: HTMLElement | null) => void;
  state: ArtifactThumbState;
  /** resolve 成功后的绝对路径；没解析或解析失败时为 null。 */
  path: string | null;
  /** `<img>` 解码失败时调用：改为显示类型图标。 */
  markBroken: () => void;
}

interface ThumbSlot {
  key: string;
  state: ArtifactThumbState;
}

export function useArtifactThumb(item: ArtifactPreviewSource): ArtifactThumb {
  const [ref, near] = useNearViewport<HTMLElement>();
  const { fileName, storedPath, threadId, fileSize, createdAt } = item;
  const itemKey = `${storedPath}|${threadId ?? ""}|${fileSize}|${createdAt ?? 0}|${fileName}`;
  // 结果连同它所属的产物一起存：换了产物时旧结果自然作废，不必在 effect 里同步重置。
  const [slot, setSlot] = useState<ThumbSlot | null>(null);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    const source = { fileName, storedPath, threadId, fileSize, createdAt };
    void runArtifactPreviewTask(
      () => loadArtifactThumb(source, () => cancelled),
      () => cancelled,
    ).then((next) => {
      if (cancelled || !next) return;
      setSlot({ key: itemKey, state: next });
    });
    return () => {
      cancelled = true;
    };
  }, [near, itemKey, fileName, storedPath, threadId, fileSize, createdAt]);

  const state = slot?.key === itemKey ? slot.state : PENDING;
  const path = "path" in state ? state.path : null;
  const markBroken = useCallback(() => {
    setSlot((prev) =>
      prev && prev.state.status === ARTIFACT_THUMB_STATUS.READY
        ? {
            key: prev.key,
            state: { status: ARTIFACT_THUMB_STATUS.NO_THUMB, path: prev.state.path },
          }
        : prev,
    );
  }, []);
  return { ref, state, path, markBroken };
}
