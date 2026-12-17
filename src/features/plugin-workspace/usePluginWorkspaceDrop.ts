/**
 * 插件工作区面板的文件拖放落点：汇聚两条入口，交给同一个回调。
 *
 * 1. **OS 拖入**：Tauri 原生拖放事件（webview 层拦截，页面内 HTML5 drop 不可用），
 *    按落点位置命中本面板，模式与 `useFilePanelDnd` 一致；
 * 2. **应用内文件树拖拽**：注册为 `localFileDrag` 的插件面板目标。面板内容是
 *    iframe 会吞指针事件，拖拽期间面板要盖透明遮罩（`dragging` 为 true 时），
 *    命中判定由 `localFileDrag` 按面板矩形做。
 *
 * 只在清单声明了 `drops` 时挂监听；扩展名和数量在前端先按声明预检（决定
 * 高亮与否），最终校验在宿主命令层，前端预检不是安全边界。
 */
import { useEffect, useRef, useState } from "react";
import type { PluginWorkspaceDrops } from "../../generated/commands";
import { TAURI_EVENT } from "../../platform/events";
import { listenTauriEvent, type UnlistenFn } from "../../platform/listen";
import { elementFromTauriDropPosition } from "../../platform/dragPosition";
import { registerPluginPaneDropTarget } from "../../platform/localFileDrag";

function pathsAcceptable(paths: string[], drops: PluginWorkspaceDrops): boolean {
  return (
    paths.length > 0 &&
    paths.length <= drops.max_files &&
    paths.every((path) => {
      const name = path.split(/[\\/]/).pop() ?? "";
      const dot = name.lastIndexOf(".");
      if (dot <= 0) return false;
      return drops.extensions.includes(name.slice(dot + 1).toLowerCase());
    })
  );
}

export function usePluginWorkspaceDrop(
  panelRef: React.RefObject<HTMLElement | null>,
  drops: PluginWorkspaceDrops | null | undefined,
  onPaths: (paths: string[]) => void,
): { dragging: boolean; over: boolean } {
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState(false);
  // 用 ref 持有最新回调，避免因回调身份变化反复重订阅 Tauri 事件。
  const onPathsRef = useRef(onPaths);
  onPathsRef.current = onPaths;

  // 入口 1：OS 原生拖入。
  useEffect(() => {
    if (!drops) return;
    const unsubs: UnlistenFn[] = [];
    let mounted = true;

    const within = (pos?: { x: number; y: number }) => {
      const el = elementFromTauriDropPosition(pos);
      return !!el && !!panelRef.current && panelRef.current.contains(el);
    };

    const setup = async () => {
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_ENTER, (e) => {
          if (!mounted) return;
          const paths = e.payload?.paths ?? [];
          setOver(within(e.payload?.position) && pathsAcceptable(paths, drops));
        }),
      );
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_LEAVE, () => {
          if (mounted) setOver(false);
        }),
      );
      unsubs.push(
        await listenTauriEvent(TAURI_EVENT.DRAG_DROP, (e) => {
          if (!mounted) return;
          setOver(false);
          const paths = e.payload?.paths ?? [];
          if (!within(e.payload?.position)) return; // 落点不在本面板，交给其它消费方
          if (!Array.isArray(paths) || !pathsAcceptable(paths, drops)) return;
          onPathsRef.current(paths);
        }),
      );
    };
    void setup();

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [drops, panelRef]);

  // 入口 2：应用内文件树拖拽。
  useEffect(() => {
    if (!drops || !panelRef.current) return;
    return registerPluginPaneDropTarget({
      element: panelRef.current,
      accepts: (paths) => pathsAcceptable(paths, drops),
      onDrop: (paths) => onPathsRef.current(paths),
      setActive: setOver,
      setDragging,
    });
  }, [drops, panelRef]);

  return { dragging, over };
}
