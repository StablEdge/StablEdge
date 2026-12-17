/**
 * 文本类产物的行数、`<title>`、前 4 行（产物卡方案 C，设计稿说明 §2 / §3.5）。
 *
 * 只用 `useArtifactThumb` resolve 之后的绝对路径去读（resolve 不过就不读），只读记录大小
 * ≤ 256 KB 的文件；结果进和缩略图同一个 LRU，排同一个并发闸。远程工作区不读，免得走 sftp。
 */
import { useEffect, useState } from "react";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { isRemoteWorkspacePath } from "../../stores/remoteWorkspacePath";
import {
  ARTIFACT_TEXT_META_MAX_BYTES,
  artifactKindOf,
  parseArtifactText,
  type ArtifactTextMeta,
} from "./artifactKind";
import {
  artifactPreviewKey,
  readArtifactPreviewCache,
  runArtifactPreviewTask,
  writeArtifactPreviewCache,
} from "./artifactPreviewCache";
import type { ArtifactItem } from "./types";

type TextMetaSource = Pick<ArtifactItem, "fileName" | "fileSize" | "createdAt">;

/** 这份产物值不值得读文本：文本类、大小已知且不超过上限。 */
export function shouldReadArtifactText(item: TextMetaSource): boolean {
  if (!artifactKindOf(item.fileName).readsText) return false;
  return item.fileSize > 0 && item.fileSize <= ARTIFACT_TEXT_META_MAX_BYTES;
}

/** 读并解析；不抛错，读不到返回 null。导出给单测。 */
export async function loadArtifactTextMeta(
  item: TextMetaSource,
  path: string,
): Promise<ArtifactTextMeta | null> {
  if (!shouldReadArtifactText(item) || isRemoteWorkspacePath(path)) return null;
  const key = artifactPreviewKey(path, item);
  const cached = readArtifactPreviewCache(key)?.text;
  if (cached) return cached;
  try {
    // 记录大小已限在上限内；按同一上限读开头，文件事后变大也不会整读进 IPC。
    const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
      path,
      maxBytes: ARTIFACT_TEXT_META_MAX_BYTES,
    });
    const meta = parseArtifactText(head.text);
    writeArtifactPreviewCache(key, { text: meta });
    return meta;
  } catch {
    return null;
  }
}

interface TextSlot {
  key: string;
  meta: ArtifactTextMeta | null;
}

/** `path` 为 resolve 后的绝对路径；为 null（还没解析 / 解析失败）时不读。 */
export function useArtifactTextMeta(
  item: TextMetaSource,
  path: string | null,
): ArtifactTextMeta | null {
  const { fileName, fileSize, createdAt } = item;
  const wanted = path !== null && shouldReadArtifactText({ fileName, fileSize, createdAt });
  const slotKey = `${path ?? ""}|${fileSize}|${createdAt ?? 0}|${fileName}`;
  const [slot, setSlot] = useState<TextSlot | null>(null);

  useEffect(() => {
    if (!wanted || path === null) return;
    let cancelled = false;
    const source = { fileName, fileSize, createdAt };
    void runArtifactPreviewTask(
      () => loadArtifactTextMeta(source, path),
      () => cancelled,
    ).then((meta) => {
      if (!cancelled) setSlot({ key: slotKey, meta });
    });
    return () => {
      cancelled = true;
    };
  }, [wanted, path, slotKey, fileName, fileSize, createdAt]);

  return slot?.key === slotKey ? slot.meta : null;
}
