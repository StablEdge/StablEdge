import { useEffect, useRef, useState } from "react";
import { TAURI_EVENT } from "../../../platform/events";
import { listenTauriEvent, type UnlistenFn } from "../../../platform/listen";
import { elementFromTauriDropPosition } from "../../../platform/dragPosition";
import {
  clearTreeDropHiliteIfInside,
  isTreeDropHiliteInside,
  setTreeDropHilite,
} from "../../../platform/localFileDrag";
import { copyInto } from "./fileActions";
import { ingestOsDrop } from "./osDropIngest";
import { clearTreeDropHover, noteTreeDropHover, resolveOsDropTarget } from "./treeDropTarget";
import type { StartCompositeTransfer } from "./useCompositeFileTransfer";

export interface FilePanelDndOptions {
  /** 当前面板根是 SSH 远程路径时，OS 拖入走流式上传而不是本机 copy。 */
  remote?: boolean;
  startTransfer?: StartCompositeTransfer;
}

/**
 * 文件面板的系统文件拖入：监听 Tauri 原生拖拽事件，仅处理落点在本面板内的
 * drop，按位置定位目标文件夹（命中 `[data-dir-path]` 否则回退根目录）。
 * 悬停过程跟踪 `drag-over`：高亮当前文件夹行，停留足够久后展开该目录。
 * 本地目标逐个 `fs_copy_path`；远程目标走 `fs_transfer_paths`。
 * 落点不在面板内则忽略（交给聊天等其它消费方）。
 */
export function useFilePanelDnd(
  panelRef: React.RefObject<HTMLElement | null>,
  rootPath: string | null,
  requestReload: (dir: string) => void,
  options?: FilePanelDndOptions,
) {
  const [isDragOver, setIsDragOver] = useState(false);
  // 用 ref 持有最新 rootPath / 回调，避免频繁重订阅 Tauri 事件。
  const rootRef = useRef(rootPath);
  const reloadRef = useRef(requestReload);
  const remoteRef = useRef(Boolean(options?.remote));
  const transferRef = useRef(options?.startTransfer);
  rootRef.current = rootPath;
  reloadRef.current = requestReload;
  remoteRef.current = Boolean(options?.remote);
  transferRef.current = options?.startTransfer;

  useEffect(() => {
    const unsubs: UnlistenFn[] = [];
    let mounted = true;

    const applyHover = (pos?: { x: number; y: number }) => {
      const panel = panelRef.current;
      const el = elementFromTauriDropPosition(pos);
      if (!el || !panel?.contains(el)) {
        setIsDragOver(false);
        if (isTreeDropHiliteInside(panel)) {
          clearTreeDropHiliteIfInside(panel);
          noteTreeDropHover(null);
        }
        return;
      }
      setIsDragOver(true);
      const root = rootRef.current;
      if (!root) return;
      const target = resolveOsDropTarget(el, panel, root);
      setTreeDropHilite(target?.hiliteEl ?? null);
      noteTreeDropHover(target?.destDir ?? null);
    };

    const clearHover = () => {
      setIsDragOver(false);
      clearTreeDropHiliteIfInside(panelRef.current);
      noteTreeDropHover(null);
    };

    const setup = async () => {
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_ENTER, (e) => {
          if (mounted) applyHover(e.payload?.position);
        }),
      );
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_OVER, (e) => {
          if (mounted) applyHover(e.payload?.position);
        }),
      );
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_LEAVE, () => {
          if (!mounted) return;
          setIsDragOver(false);
          setTreeDropHilite(null);
          clearTreeDropHover();
        }),
      );
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_DROP, async (e) => {
          if (!mounted) return;
          setIsDragOver(false);
          setTreeDropHilite(null);
          clearTreeDropHover();
          const root = rootRef.current;
          if (!root) return;
          const el = elementFromTauriDropPosition(e.payload?.position);
          const panel = panelRef.current;
          if (!el || !panel?.contains(el)) return;
          const paths = e.payload?.paths ?? [];
          if (!Array.isArray(paths) || paths.length === 0) return;

          const destDir = resolveOsDropTarget(el, panel, root)?.destDir ?? root;
          await ingestOsDrop({
            sources: paths,
            destDir,
            remote: remoteRef.current,
            copyInto,
            startTransfer: transferRef.current,
            reload: reloadRef.current,
          });
        }),
      );
    };
    void setup();

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
      clearHover();
    };
  }, [panelRef]);

  return { isDragOver };
}
