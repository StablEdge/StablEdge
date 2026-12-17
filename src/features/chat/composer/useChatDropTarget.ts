/**
 * 输入框的拖放落点：应用内指针拖拽（文件面板 / 产物 / 侧栏对话 / 标签 → 输入框）与
 * Tauri 原生拖入（资源管理器）共用一个 drop 目标。分屏下落到哪一栏、高亮给谁，统一由
 * `platform/chatDropTargets` 按指针当前位置决定，这里只登记目标、接原生事件。
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ContextReference } from "../../../entities/chat";
import { TAURI_EVENT } from "../../../platform/events";
import { listenTauriEvent, type UnlistenFn } from "../../../platform/listen";
import { clientPointFromTauriPosition } from "../../../platform/dragPosition";
import {
  nativeChatDropTarget,
  registerChatDropTarget,
  type ChatDropTarget,
} from "../../../platform/localFileDrag";
import type { PluginChipDropRequest } from "../../../platform/chatDropTargets";
import { logger } from "../../../platform/log";
import { withoutClaimedThemePackages } from "../../../platform/themePackageDrop";

type DropPoint = { x: number; y: number };

interface UseChatDropTargetOptions {
  /** 本栏当前标签才登记；后台标签保持挂载但不接拖放。 */
  active: boolean;
  /** 只接落在这块元素里的拖放（编辑态气泡 / 排队编辑框）。 */
  dropScopeRef?: RefObject<HTMLElement | null>;
  /** 分屏：本栏区域。 */
  regionRef?: RefObject<HTMLElement | null>;
  /** 聚焦栏：接无落点的投递。 */
  primary: boolean;
  /** `point`：松手处的视口坐标（原生拖入才有），第一个 chip 落在那里。 */
  onFiles: (paths: string[], point?: DropPoint | null) => unknown;
  onReferences: (refs: ContextReference[]) => void;
  /**
   * 插件包裹松手落在本目标：同步返回是否接住，放入在后台完成。缺省 = 不接包裹
   * （编辑态气泡、排队编辑框），包裹拖到这里算没命中。
   */
  onPluginChip?: (request: PluginChipDropRequest, point: DropPoint | null) => boolean;
}

export function useChatDropTarget({
  active,
  dropScopeRef,
  regionRef,
  primary,
  onFiles,
  onReferences,
  onPluginChip,
}: UseChatDropTargetOptions) {
  const [isDragOver, setIsDragOver] = useState(false);
  const filesRef = useRef(onFiles);
  const referencesRef = useRef(onReferences);
  const pluginChipRef = useRef(onPluginChip);
  useEffect(() => {
    filesRef.current = onFiles;
    referencesRef.current = onReferences;
    pluginChipRef.current = onPluginChip;
  }, [onFiles, onReferences, onPluginChip]);
  // 只有「接不接」变了才重登记；回调本身每次渲染都换身份，走 latest-ref。
  const acceptsPluginChip = onPluginChip !== undefined;

  const targetRef = useRef<ChatDropTarget | null>(null);
  useEffect(() => {
    if (!active) return undefined;
    const target: ChatDropTarget = {
      onDrop: (paths) => void filesRef.current(paths),
      onDropReferences: (refs) => referencesRef.current(refs),
      onDropPluginChip: acceptsPluginChip
        ? (request, point) => pluginChipRef.current?.(request, point) ?? false
        : undefined,
      setActive: setIsDragOver,
      element: dropScopeRef?.current,
      region: regionRef?.current,
      primary,
    };
    targetRef.current = target;
    const unregister = registerChatDropTarget(target);
    return () => {
      unregister();
      targetRef.current = null;
    };
  }, [active, dropScopeRef, regionRef, primary, acceptsPluginChip]);

  useEffect(() => {
    if (!active) {
      setIsDragOver(false);
      return undefined;
    }
    const unsubs: UnlistenFn[] = [];
    let mounted = true;
    // 每次移动都按坐标重算归属：高亮只留在指针所在的那一栏，落在文件面板等自接区域则让出。
    const owns = (position?: DropPoint) =>
      !!targetRef.current &&
      nativeChatDropTarget(clientPointFromTauriPosition(position)) === targetRef.current;

    // 卸载时订阅可能还没走完：之后才到的取消函数当场调掉（前端空值审查 D2）。
    const keep = (off: UnlistenFn) => (mounted ? void unsubs.push(off) : off());
    const setup = async () => {
      for (const name of [TAURI_EVENT.DRAG_ENTER, TAURI_EVENT.DRAG_OVER] as const) {
        keep(
          await listenTauriEvent(name, (event) => {
            if (mounted) setIsDragOver(owns(event.payload?.position));
          }),
        );
      }
      keep(
        await listenTauriEvent(TAURI_EVENT.DRAG_LEAVE, () => {
          if (mounted) setIsDragOver(false);
        }),
      );
      keep(
        await listenTauriEvent(TAURI_EVENT.DRAG_DROP, (event) => {
          if (!mounted) return;
          setIsDragOver(false);
          if (!owns(event.payload?.position)) return;
          const raw = event.payload?.paths ?? (event.payload as unknown as string[]);
          const point = clientPointFromTauriPosition(event.payload?.position);
          // 落在输入卡片之外的 `.sdt` 由主题导入接走（useThemeFileDrop），这里不再当附件。
          const paths = Array.isArray(raw) ? withoutClaimedThemePackages(raw, point) : raw;
          if (Array.isArray(paths) && paths.length) void filesRef.current(paths, point);
        }),
      );
    };
    setup().catch((err) => logger.warn("Failed to subscribe to drag-drop events:", err));

    return () => {
      mounted = false;
      unsubs.forEach((fn) => fn());
    };
  }, [active]);

  return { isDragOver, setIsDragOver };
}
