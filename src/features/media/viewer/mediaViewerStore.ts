/**
 * 媒体查看器状态（方案 §3、§6）：当前列表、当前张、所在对话、是否在编辑当前图片。
 * 首尾不循环（Q3）；列表刷新时按 `sourceKey` 保持当前张；编辑模式下锁定当前张。
 */
import { create } from "zustand";
import type { MediaItem, MediaViewerOrigin } from "./mediaViewerTypes";

/** 查看器内错误条的内容（应用提醒层级低于查看器，会被遮罩盖住）。 */
export interface MediaViewerError {
  title: string;
  message?: string;
}

interface MediaViewerState {
  items: MediaItem[];
  index: number;
  threadId: string | null;
  /** 打开来源（输入框 chip 才有）；决定编辑后能不能「确定修改」。 */
  origin: MediaViewerOrigin | null;
  /** 正在编辑当前图片（方案 §6）；只有图片能进入。 */
  editMode: boolean;
  /** 当前显示的错误；切换图片、重新打开或关闭时清空。 */
  error: MediaViewerError | null;
  showError: (error: MediaViewerError) => void;
  dismissError: () => void;
  show: (
    items: MediaItem[],
    index: number,
    threadId: string | null,
    origin?: MediaViewerOrigin | null,
  ) => void;
  close: () => void;
  /** 当前张是图片时进入编辑模式；视频或空列表不响应。 */
  enterEdit: () => void;
  exitEdit: () => void;
  next: () => void;
  prev: () => void;
  /** 列表变化（流式新增图片）时替换列表，当前张不变。 */
  setItems: (items: MediaItem[]) => void;
}

const INITIAL = {
  items: [] as MediaItem[],
  index: 0,
  threadId: null,
  origin: null,
  editMode: false,
  error: null,
};

function clampIndex(index: number, length: number): number {
  if (length === 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

export const useMediaViewerStore = create<MediaViewerState>((set, get) => ({
  ...INITIAL,
  show: (items, index, threadId, origin = null) =>
    set({
      items,
      index: clampIndex(index, items.length),
      threadId,
      origin,
      editMode: false,
      error: null,
    }),
  close: () => set(INITIAL),
  showError: (error) => set({ error }),
  dismissError: () => set({ error: null }),
  enterEdit: () => {
    if (currentMediaItem(get())?.kind === "image") set({ editMode: true });
  },
  exitEdit: () => set({ editMode: false }),
  next: () => {
    const { index, items, editMode } = get();
    if (!editMode && index < items.length - 1) set({ index: index + 1, error: null });
  },
  prev: () => {
    const { index, editMode } = get();
    if (!editMode && index > 0) set({ index: index - 1, error: null });
  },
  setItems: (nextItems) => {
    const { items, index } = get();
    const current = items[index];
    if (!current) return;
    const found = nextItems.findIndex((item) => item.sourceKey === current.sourceKey);
    // 当前张不在新列表里（例如输入框里未发送的图）时保留原列表。
    if (found < 0) return;
    set({ items: nextItems, index: found });
  },
}));

export function currentMediaItem(state: Pick<MediaViewerState, "items" | "index">) {
  return state.items[state.index] ?? null;
}
