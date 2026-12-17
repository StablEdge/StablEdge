/**
 * 专注中盯着的日志文件（运行时）。随 `focusStore` 的开始 / 结束 / 草稿并入一起走：
 *
 * - 每个文件一个宿主盯梢，`focus_file_event` 由 `useFocusHostEvents` 按 `watch_id` 认领进来；
 * - 新一类报错（hit）攒进 `pending`，发专注轮次时由 `takeHits` 取走；同类又出现（repeat）
 *   只更新次数，不触发新的一轮；
 * - 卡片上的文字缩略图按 `fileKey` 缓存。
 */
import { create } from "zustand";
import type {
  FocusFileEventPayload,
  FocusFileState,
  FocusStopReason,
  FocusWatchStoppedPayload,
} from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { SSH_CONNECTION_STATUS, useSshConnectionStore } from "../../stores/sshConnectionStore";
import {
  FILE_PREVIEW_LINES,
  fileKey,
  MAX_PENDING_HITS,
  type FocusFileHit,
  type FocusFileTarget,
} from "./focusFiles";
import { hostPatterns, type FocusTerminalRules } from "./focusTerminals";

export interface FocusFileStatus {
  state: FocusFileState;
  linesPerSec: number;
  skippedBytes: number;
  message: string;
}

export interface FocusFileWatch {
  watchId: string;
  target: FocusFileTarget;
  stopped: { reason: FocusStopReason; message: string | null } | null;
  status: FocusFileStatus | null;
  /** 还没发进专注轮次的命中，每类一条。 */
  pending: FocusFileHit[];
  lastHit: FocusFileHit | null;
}

interface FocusFileStoreState {
  byThread: Record<string, FocusFileWatch[]>;
  /** fileKey → 最后几行；读不到时没有这一项。 */
  previews: Record<string, string>;

  /** 开盯；任一文件开不起来就把已开的关掉，再把错误抛给调用方。 */
  startFor: (
    threadKey: string,
    targets: FocusFileTarget[],
    rules: FocusTerminalRules,
  ) => Promise<void>;
  stopFor: (threadKey: string) => Promise<void>;
  stopAll: () => Promise<void>;
  moveThread: (fromKey: string, toThreadId: string) => void;
  /** 认领一个事件；新一类报错时 `fresh` 为真，要攒进专注轮次。 */
  handleEvent: (payload: FocusFileEventPayload) => { threadKey: string; fresh: boolean } | null;
  handleStopped: (payload: FocusWatchStoppedPayload) => boolean;
  /** 取走这些盯梢攒着的命中（取完清空）。 */
  takeHits: (threadKey: string, watchIds: Set<string>) => [FocusFileWatch, FocusFileHit[]][];
  refreshPreview: (target: FocusFileTarget) => Promise<void>;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _dropped, ...rest } = record;
  return rest;
}

function stopWatches(watches: FocusFileWatch[]): Promise<unknown> {
  return Promise.all(
    watches
      .filter((w) => w.stopped === null)
      .map((w) =>
        invokeCmd(CMD.FOCUS_WATCH_STOP, { watchId: w.watchId }).catch((error) => {
          logger.warn("focus file watch stop failed:", error);
          return false;
        }),
      ),
  );
}

function applyEvent(watch: FocusFileWatch, payload: FocusFileEventPayload): FocusFileWatch {
  switch (payload.kind) {
    case "hit": {
      const hit: FocusFileHit = {
        classId: payload.class_id,
        keyword: payload.keyword,
        line: payload.line,
        excerpt: payload.excerpt,
        repeats: 0,
        at: Date.now(),
      };
      return { ...watch, lastHit: hit, pending: [...watch.pending, hit].slice(-MAX_PENDING_HITS) };
    }
    case "repeat": {
      const bump = (hit: FocusFileHit) =>
        hit.classId === payload.class_id ? { ...hit, repeats: payload.count } : hit;
      return {
        ...watch,
        pending: watch.pending.map(bump),
        lastHit: watch.lastHit && bump(watch.lastHit),
      };
    }
    case "status":
      return {
        ...watch,
        status: {
          state: payload.state,
          linesPerSec: payload.lines_per_sec,
          skippedBytes: payload.skipped_bytes,
          message: payload.message,
        },
      };
  }
}

export const useFocusFileStore = create<FocusFileStoreState>()((set, get) => {
  const findThread = (watchId: string): string | null =>
    Object.keys(get().byThread).find((key) =>
      get().byThread[key].some((w) => w.watchId === watchId),
    ) ?? null;

  const patch = (threadKey: string, watchId: string, fn: (w: FocusFileWatch) => FocusFileWatch) =>
    set((s) => ({
      byThread: {
        ...s.byThread,
        [threadKey]: (s.byThread[threadKey] ?? []).map((w) => (w.watchId === watchId ? fn(w) : w)),
      },
    }));

  return {
    byThread: {},
    previews: {},

    startFor: async (threadKey, targets, rules) => {
      if (targets.length === 0) return;
      const watches: FocusFileWatch[] = [];
      try {
        for (const target of targets) {
          const watchId = await invokeCmd(CMD.FOCUS_FILE_WATCH_START, {
            source: target.source,
            rules: hostPatterns(rules),
          });
          watches.push({
            watchId,
            target,
            stopped: null,
            status: null,
            pending: [],
            lastHit: null,
          });
        }
      } catch (error) {
        await stopWatches(watches);
        throw error;
      }
      set((s) => ({ byThread: { ...s.byThread, [threadKey]: watches } }));
    },

    stopFor: async (threadKey) => {
      const watches = get().byThread[threadKey];
      if (!watches) return;
      set((s) => ({ byThread: without(s.byThread, threadKey) }));
      await stopWatches(watches);
    },

    stopAll: async () => {
      const all = Object.values(get().byThread).flat();
      set({ byThread: {} });
      await stopWatches(all);
    },

    moveThread: (fromKey, toThreadId) => {
      const watches = get().byThread[fromKey];
      if (!watches || get().byThread[toThreadId]) return;
      set((s) => ({ byThread: { ...without(s.byThread, fromKey), [toThreadId]: watches } }));
    },

    handleEvent: (payload) => {
      const threadKey = findThread(payload.watch_id);
      if (!threadKey) return null;
      patch(threadKey, payload.watch_id, (w) => applyEvent(w, payload));
      if (payload.kind === "hit") {
        const watch = get().byThread[threadKey].find((w) => w.watchId === payload.watch_id);
        if (watch) void get().refreshPreview(watch.target);
      }
      return { threadKey, fresh: payload.kind === "hit" };
    },

    handleStopped: (payload) => {
      const threadKey = findThread(payload.watch_id);
      if (!threadKey) return false;
      patch(threadKey, payload.watch_id, (w) => ({
        ...w,
        stopped: { reason: payload.reason, message: payload.message || null },
      }));
      return true;
    },

    takeHits: (threadKey, watchIds) => {
      const taken = (get().byThread[threadKey] ?? [])
        .filter((w) => watchIds.has(w.watchId) && w.pending.length > 0)
        .map((w): [FocusFileWatch, FocusFileHit[]] => [w, w.pending]);
      for (const [watch] of taken) patch(threadKey, watch.watchId, (w) => ({ ...w, pending: [] }));
      return taken;
    },

    refreshPreview: async (target) => {
      const key = fileKey(target.source);
      // 宿主取会话时会自动重连；连接没开着就不为了一张缩略图去连。
      const { source } = target;
      const status = useSshConnectionStore.getState().statusByProfile;
      if (source.kind === "ssh" && status[source.profile_id] !== SSH_CONNECTION_STATUS.CONNECTED) {
        return;
      }
      try {
        const text = await invokeCmd(CMD.FOCUS_FILE_PEEK, {
          source: target.source,
          maxLines: FILE_PREVIEW_LINES,
        });
        set((s) => ({ previews: { ...s.previews, [key]: text } }));
      } catch (error) {
        logger.debug("focus file preview unavailable:", error);
        set((s) => ({ previews: without(s.previews, key) }));
      }
    },
  };
});
