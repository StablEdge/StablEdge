/**
 * 「在云盘中定位」请求的两个接收端：
 * - `useCloudLocateMode`：知识库页把模式切到云盘；
 * - `useCloudLocateFolder`：云盘视图取目录链、打开所在目录后清掉请求。
 */
import { useEffect } from "react";
import {
  resolveCloudFolderPath,
  useCloudLocateStore,
  type CloudLocatePathEntry,
} from "./cloudLocateStore";

const CLOUD_MODE = "cloud";

/** `setMode` 传 `useState` 的 setter（引用稳定），收到定位请求时切到云盘模式。 */
export function useCloudLocateMode(setMode: (mode: typeof CLOUD_MODE) => void): void {
  const seq = useCloudLocateStore((s) => s.request?.seq);
  useEffect(() => {
    if (seq) setMode(CLOUD_MODE);
  }, [seq, setMode]);
}

export function useCloudLocateFolder(openPath: (path: CloudLocatePathEntry[]) => void): void {
  const request = useCloudLocateStore((s) => s.request);
  useEffect(() => {
    if (!request) return undefined;
    let active = true;
    void resolveCloudFolderPath(request.parentUuid).then((path) => {
      if (!active) return;
      if (path.length > 0) openPath(path);
      useCloudLocateStore.getState().clear(request.seq);
    });
    return () => {
      active = false;
    };
  }, [request, openPath]);
}
