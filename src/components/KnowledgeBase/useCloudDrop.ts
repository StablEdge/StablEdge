/**
 * 云知识库右侧整块的拖入上传：webview 拦掉了页面内的 HTML5 drop，只能听 Tauri 原生拖放事件，
 * 按落点是否在投放区内判断（与「资料」页签 `useKnowledgeDrop` 同一做法）。投放区要带
 * `data-fs-dropzone`，聊天附件的监听才会让出这次拖放。
 *
 * 拖进来时先取各路径的本机大小，投放区据此显示「N 个文件，共 X MB」；文件夹不上传，单独计数。
 */
import { useEffect, useRef, useState } from "react";
import { CMD } from "../../platform/commands";
import { elementFromTauriDropPosition } from "../../platform/dragPosition";
import { TAURI_EVENT } from "../../platform/events";
import { invokeCmd, isTauriRuntime } from "../../platform/invoke";
import { listenTauriEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";

export interface CloudDropSummary {
  files: string[];
  folders: number;
  bytes: number;
}

type Position = { x: number; y: number } | undefined;

async function summarize(paths: readonly string[]): Promise<CloudDropSummary> {
  const stats = await Promise.all(
    paths.map(async (path) => {
      try {
        const meta = await invokeCmd(CMD.FS_STAT, { path });
        return { path, isFile: meta.is_file, size: meta.size };
      } catch (error) {
        logger.warn("[CloudKnowledgeView] stat dropped path failed", error);
        return { path, isFile: false, size: 0 };
      }
    }),
  );
  const files = stats.filter((stat) => stat.isFile);
  return {
    files: files.map((stat) => stat.path),
    folders: stats.length - files.length,
    bytes: files.reduce((sum, stat) => sum + stat.size, 0),
  };
}

export function useCloudDrop(
  zoneRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  onDrop: (summary: CloudDropSummary) => void,
): { over: boolean; summary: CloudDropSummary | null } {
  const [over, setOver] = useState(false);
  const [summary, setSummary] = useState<CloudDropSummary | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    // 浏览器预览与单测里没有原生拖放事件。
    if (!enabled || !isTauriRuntime()) {
      setOver(false);
      setSummary(null);
      return;
    }
    const unsubs: UnlistenFn[] = [];
    let mounted = true;
    /** 进入时开始取大小；松手时等它算完（通常早已完成）。 */
    let pending: Promise<CloudDropSummary> | null = null;
    const within = (position: Position) => {
      const el = elementFromTauriDropPosition(position);
      return !!el && !!zoneRef.current && zoneRef.current.contains(el);
    };
    const reset = () => {
      pending = null;
      setOver(false);
      setSummary(null);
    };

    const setup = async () => {
      const subscriptions = await Promise.all([
        listenTauriEvent(TAURI_EVENT.DRAG_ENTER, (event) => {
          if (!mounted) return;
          const paths = event.payload?.paths ?? [];
          const current = summarize(Array.isArray(paths) ? paths : []);
          pending = current;
          void current.then((next) => {
            if (mounted && pending === current) setSummary(next);
          });
          setOver(within(event.payload?.position));
        }),
        listenTauriEvent(TAURI_EVENT.DRAG_OVER, (event) => {
          if (mounted) setOver(within(event.payload?.position));
        }),
        listenTauriEvent(TAURI_EVENT.DRAG_LEAVE, () => {
          if (mounted) reset();
        }),
        listenTauriEvent(TAURI_EVENT.DRAG_DROP, (event) => {
          if (!mounted) return;
          const inside = within(event.payload?.position);
          const paths = event.payload?.paths ?? [];
          const current = pending ?? summarize(Array.isArray(paths) ? paths : []);
          reset();
          if (!inside) return;
          void current.then((next) => {
            if (mounted && (next.files.length > 0 || next.folders > 0)) onDropRef.current(next);
          });
        }),
      ]);
      if (mounted) unsubs.push(...subscriptions);
      else subscriptions.forEach((fn) => fn());
    };
    setup().catch((error) => logger.warn("[CloudKnowledgeView] subscribe drop failed", error));

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [enabled, zoneRef]);

  return { over, summary };
}
