/**
 * 输入框附件列表的状态，顺带管粘贴图片缩略图（`URL.createObjectURL`）的生命周期。
 *
 * 粘贴的位图在落盘前用 object URL 做缩略图。原先只在发送和落盘失败时 revoke：
 * 用户删掉 chip、关掉标签、换账号卸载输入框时，这个 URL 一直挂着，背后整张原图的 Blob
 * 也释放不了。这里统一兜底：URL 从列表里消失就 revoke，输入框卸载时把剩下的全部 revoke。
 * 同一个 URL 重复 revoke 是无害的，发送路径原有的 revoke 保留不动。
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AttachedFile } from "../../../components/Chat/chatInput";
import { OBJECT_URL_PREFIX } from "./constants";

export function objectUrlsOf(files: readonly AttachedFile[]): Set<string> {
  const urls = new Set<string>();
  for (const file of files) {
    if (file.thumbnailUrl?.startsWith(OBJECT_URL_PREFIX)) urls.add(file.thumbnailUrl);
  }
  return urls;
}

export function useAttachedFilesState(): [
  AttachedFile[],
  Dispatch<SetStateAction<AttachedFile[]>>,
] {
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const liveRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const next = objectUrlsOf(files);
    for (const url of liveRef.current) if (!next.has(url)) URL.revokeObjectURL(url);
    liveRef.current = next;
  }, [files]);

  useEffect(
    () => () => {
      for (const url of liveRef.current) URL.revokeObjectURL(url);
      liveRef.current = new Set();
    },
    [],
  );

  return [files, setFiles];
}
