/**
 * 「资料」页签的拖入上传：Tauri 原生拖放事件（webview 拦掉了页面内的 HTML5 drop），
 * 按落点是否在投放区内判断，与 `usePluginWorkspaceDrop` 同一做法。投放区要带
 * `data-fs-dropzone`，聊天附件的监听才会让出这次拖放。
 */
import { useEffect, useRef, useState } from "react";
import { elementFromTauriDropPosition } from "../../platform/dragPosition";
import { TAURI_EVENT } from "../../platform/events";
import { listenTauriEvent, type UnlistenFn } from "../../platform/listen";

export function useKnowledgeDrop(
  zoneRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  onPaths: (paths: string[]) => void,
): boolean {
  const [over, setOver] = useState(false);
  const onPathsRef = useRef(onPaths);
  onPathsRef.current = onPaths;

  useEffect(() => {
    if (!enabled) return;
    const unsubs: UnlistenFn[] = [];
    let mounted = true;
    const within = (pos?: { x: number; y: number }) => {
      const el = elementFromTauriDropPosition(pos);
      return !!el && !!zoneRef.current && zoneRef.current.contains(el);
    };

    const setup = async () => {
      const subscriptions = await Promise.all([
        listenTauriEvent(TAURI_EVENT.DRAG_ENTER, (e) => {
          if (mounted) setOver(within(e.payload?.position));
        }),
        listenTauriEvent(TAURI_EVENT.DRAG_LEAVE, () => {
          if (mounted) setOver(false);
        }),
        listenTauriEvent(TAURI_EVENT.DRAG_DROP, (e) => {
          if (!mounted) return;
          setOver(false);
          const paths = e.payload?.paths ?? [];
          if (!within(e.payload?.position) || !Array.isArray(paths) || paths.length === 0) return;
          onPathsRef.current(paths);
        }),
      ]);
      if (mounted) unsubs.push(...subscriptions);
      else subscriptions.forEach((fn) => fn());
    };
    void setup();

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [enabled, zoneRef]);

  return over;
}
