/**
 * 媒体查看器入口：React 组件和 contentEditable 的原生 DOM 事件共用。
 *
 * - 本机文件在「打开方式」里设成系统程序时交给系统（保留原灯箱判定）；
 * - 图片且带 `threadId` 时枚举整段对话的图片做左右切换，找不到当前张则只看这一张；
 * - 视频只看当前这一个（Q3）。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import type { ChatState } from "../../../stores/chatState";
import { buildRenderTurns } from "../../../stores/renderTurns";
import { openWithSystem } from "../../open-with/openWith";
import { readOpenWithPrefs } from "../../open-with/openWithPrefs";
import { resolveOpenAction } from "../../open-with/resolveOpenAction";
import { collectThreadImages, peerBubbleSegmentIds } from "./collectThreadImages";
import { useMediaViewerStore } from "./mediaViewerStore";
import type { MediaItem, MediaViewerRequest } from "./mediaViewerTypes";

type SegmentSources = Pick<ChatState, "segmentsByThread" | "renderPagesByThread">;

/**
 * 对话里能拿到的全部段：完整水合的 `segmentsByThread` 与分页载入的 `renderPagesByThread` 合并，
 * 按段 id 去重（完整那份优先）。打开历史对话时默认只分页载入尾部、`segmentsByThread` 为空，
 * 只读后者会让图组只剩当前这一张。
 */
export function threadSegments(state: SegmentSources, threadId: string): ChatSegment[] {
  const full = state.segmentsByThread[threadId] ?? [];
  const page = state.renderPagesByThread?.[threadId]?.segments ?? [];
  if (page.length === 0) return full;
  if (full.length === 0) return page;
  const seen = new Set(full.map((segment) => segment.id));
  return [...full, ...page.filter((segment) => !seen.has(segment.id))];
}

/** 当前对话的全部图片（含分页载入、尚未完整水合的轮次）。 */
export function threadImages(threadId: string): MediaItem[] {
  const state = useChatStore.getState();
  const segments = threadSegments(state, threadId);
  return collectThreadImages(buildRenderTurns(segments), {
    fileOutputs: state.fileOutputsByThread[threadId] ?? [],
    bubbleSegmentIds: peerBubbleSegmentIds(segments),
  });
}

/** 列表与当前张：当前张不在列表里时只含它自己。 */
export function itemsForRequest({ item, threadId }: MediaViewerRequest): {
  items: MediaItem[];
  index: number;
} {
  if (item.kind !== "image" || !threadId) return { items: [item], index: 0 };
  const items = threadImages(threadId);
  const index = items.findIndex((candidate) => candidate.sourceKey === item.sourceKey);
  if (index < 0) return { items: [item], index: 0 };
  // 枚举里这张没带说明（如生图卡在未展开的子代理分组里另有一份）时，用调用方带来的那份。
  if (item.caption && !items[index].caption) {
    items[index] = { ...items[index], caption: item.caption };
  }
  return { items, index };
}

let unsubscribeLive: (() => void) | null = null;

/** 流式输出新出图片时刷新列表，当前张保持不变；查看器关闭时退订。 */
function followThread(threadId: string): void {
  unsubscribeLive?.();
  const initial = useChatStore.getState();
  let lastSegments = initial.segmentsByThread[threadId];
  let lastPage = initial.renderPagesByThread?.[threadId];
  let lastOutputs = initial.fileOutputsByThread[threadId];
  const stopChat = useChatStore.subscribe((state) => {
    const segments = state.segmentsByThread[threadId];
    const page = state.renderPagesByThread?.[threadId];
    const outputs = state.fileOutputsByThread[threadId];
    if (segments === lastSegments && page === lastPage && outputs === lastOutputs) return;
    lastSegments = segments;
    lastPage = page;
    lastOutputs = outputs;
    useMediaViewerStore.getState().setItems(threadImages(threadId));
  });
  const stopViewer = useMediaViewerStore.subscribe((state) => {
    if (state.items.length === 0) stop();
  });
  function stop() {
    stopChat();
    stopViewer();
    if (unsubscribeLive === stop) unsubscribeLive = null;
  }
  unsubscribeLive = stop;
}

/** 「打开方式」设为系统程序的本机文件交给系统，返回 true 表示已处理。 */
function handedToSystem(path: string | undefined): boolean {
  if (!path) return false;
  const action = resolveOpenAction(
    { path, source: "imageLightbox" },
    { prefs: readOpenWithPrefs(), editorVisible: true },
  );
  if (action.kind !== "system") return false;
  void openWithSystem(path).catch((error: unknown) =>
    logger.warn("[media-viewer] 系统打开失败", path, error),
  );
  return true;
}

export interface OpenMediaViewerOptions {
  /** 调用方已按「打开方式」判定过（如产物卡、路径链接），不再重复判定。 */
  skipOpenWith?: boolean;
}

export function openMediaViewer(
  request: MediaViewerRequest,
  { skipOpenWith = false }: OpenMediaViewerOptions = {},
): void {
  const { item } = request;
  if (!item.path && !item.src) return;
  if (!skipOpenWith && item.kind === "image" && handedToSystem(item.path)) return;
  const threadId = request.threadId ?? null;
  const { items, index } = itemsForRequest(request);
  useMediaViewerStore.getState().show(items, index, threadId, request.origin ?? null);
  // 只有一张时也要跟：分页补载更早的轮次或流式新出图后，图组才能长出来。
  if (threadId && request.item.kind === "image") followThread(threadId);
}

export function closeMediaViewer(): void {
  useMediaViewerStore.getState().close();
}
