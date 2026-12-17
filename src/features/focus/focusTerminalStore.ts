/**
 * 专注中盯着的终端（运行时）。随 `focusStore` 的开始 / 结束 / 草稿并入一起走，单独放这里
 * 免得画面那套状态跟着变：
 *
 * - 每个终端一个宿主盯梢，命中由 `useFocusHostEvents` 按 `watch_id` 认领进来；
 * - 开了「允许执行」时把用户开的终端交给这条对话的 agent 写入，结束专注即收回。草稿对话
 *   还没有真实对话 id，等首次发送并入时再交；
 * - 卡片上的文字缩略图按 `shell_id` 缓存。
 */
import { create } from "zustand";
import type {
  FocusStopReason,
  FocusTerminalRef,
  FocusTerminalTriggerPayload,
  FocusWatchStoppedPayload,
} from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import {
  hostPatterns,
  TERMINAL_PREVIEW_LINES,
  type FocusTerminalRules,
  type FocusTerminalTarget,
} from "./focusTerminals";

/** 与 `focusStore.DRAFT_FOCUS_KEY` 相同；这里不反向引用 `focusStore`。 */
const DRAFT_KEY = "__draft__";

export interface FocusTerminalWatch {
  watchId: string;
  target: FocusTerminalTarget;
  stopped: { reason: FocusStopReason; message: string | null } | null;
  lastTrigger: FocusTerminalTriggerPayload | null;
  lastTriggerAt: number | null;
  /** 用户在终端面板上收回了写入授权；专注照盯，只是 agent 不能再往里写。 */
  revoked?: boolean;
}

export interface FocusTerminalSession {
  /** 用户开了「允许执行」。 */
  exec: boolean;
  watches: FocusTerminalWatch[];
}

interface FocusTerminalState {
  byThread: Record<string, FocusTerminalSession>;
  /** shell_id → 最近几行；取不到时没有这一项。 */
  previews: Record<string, string>;

  /** 开盯；任一终端开不起来就把已开的关掉、收回授权，再把错误抛给调用方。 */
  startFor: (
    threadKey: string,
    targets: FocusTerminalTarget[],
    rules: FocusTerminalRules,
  ) => Promise<void>;
  stopFor: (threadKey: string) => Promise<void>;
  stopAll: () => Promise<void>;
  /** 草稿对话首次发送后并入真实对话；开了「允许执行」的这时才交出终端。 */
  moveThread: (fromKey: string, toThreadId: string) => void;
  /** 记下一次命中，返回认领它的对话键；不是本窗口开的盯梢返回 `null`。 */
  handleTrigger: (payload: FocusTerminalTriggerPayload) => string | null;
  /** 认领到返回 `true`。 */
  handleStopped: (payload: FocusWatchStoppedPayload) => boolean;
  /** 发给 sidecar 的终端清单（停了的不算）。 */
  turnTerminals: (threadKey: string) => FocusTerminalRef[];
  refreshPreview: (shellId: string) => Promise<void>;
  /** 收回一个终端的写入授权（终端面板上的「收回」）。 */
  revokeShell: (shellId: string) => Promise<void>;
}

/** 这个终端此刻交给了哪条对话写入；没交出去返回 `null`。草稿对话还没交。 */
export function grantedThreadOf(
  byThread: Record<string, FocusTerminalSession>,
  shellId: string,
): string | null {
  for (const [key, session] of Object.entries(byThread)) {
    if (!session.exec || key === DRAFT_KEY) continue;
    const granted = session.watches.some(
      (w) =>
        w.target.shellId === shellId &&
        w.target.owner === "user" &&
        w.stopped === null &&
        !w.revoked,
    );
    if (granted) return key;
  }
  return null;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _dropped, ...rest } = record;
  return rest;
}

function stopWatches(watches: FocusTerminalWatch[]): Promise<unknown> {
  return Promise.all(
    watches
      .filter((w) => w.stopped === null)
      .map((w) =>
        invokeCmd(CMD.FOCUS_WATCH_STOP, { watchId: w.watchId }).catch((error) => {
          logger.warn("focus terminal watch stop failed:", error);
          return false;
        }),
      ),
  );
}

function grantableShells(session: FocusTerminalSession): string[] {
  return session.watches
    .filter((w) => w.target.owner === "user" && !w.revoked)
    .map((w) => w.target.shellId);
}

async function grant(threadId: string, session: FocusTerminalSession): Promise<void> {
  const shellIds = grantableShells(session);
  if (!session.exec || shellIds.length === 0) return;
  await invokeCmd(CMD.FOCUS_TERMINAL_GRANT, { threadId, shellIds });
}

function revoke(threadKey: string, session: FocusTerminalSession): Promise<unknown> {
  if (!session.exec || threadKey === DRAFT_KEY) return Promise.resolve();
  return invokeCmd(CMD.FOCUS_TERMINAL_REVOKE, { threadId: threadKey }).catch((error) =>
    logger.warn("focus terminal revoke failed:", error),
  );
}

export const useFocusTerminalStore = create<FocusTerminalState>()((set, get) => {
  const findSession = (watchId: string): [string, FocusTerminalSession] | null => {
    for (const [key, session] of Object.entries(get().byThread)) {
      if (session.watches.some((w) => w.watchId === watchId)) return [key, session];
    }
    return null;
  };

  const putWatch = (
    threadKey: string,
    session: FocusTerminalSession,
    watchId: string,
    patch: Partial<FocusTerminalWatch>,
  ) =>
    set((s) => ({
      byThread: {
        ...s.byThread,
        [threadKey]: {
          ...session,
          watches: session.watches.map((w) => (w.watchId === watchId ? { ...w, ...patch } : w)),
        },
      },
    }));

  return {
    byThread: {},
    previews: {},

    startFor: async (threadKey, targets, rules) => {
      if (targets.length === 0) return;
      const session: FocusTerminalSession = { exec: rules.allowExec, watches: [] };
      try {
        for (const target of targets) {
          const watchId = await invokeCmd(CMD.FOCUS_TERMINAL_WATCH_START, {
            shellId: target.shellId,
            rules: {
              ...hostPatterns(rules),
              exit_code: rules.exitCode && target.exitCodeSupported,
            },
          });
          session.watches.push({
            watchId,
            target,
            stopped: null,
            lastTrigger: null,
            lastTriggerAt: null,
          });
        }
        if (threadKey !== DRAFT_KEY) await grant(threadKey, session);
      } catch (error) {
        await stopWatches(session.watches);
        throw error;
      }
      set((s) => ({ byThread: { ...s.byThread, [threadKey]: session } }));
    },

    stopFor: async (threadKey) => {
      const session = get().byThread[threadKey];
      if (!session) return;
      set((s) => ({ byThread: without(s.byThread, threadKey) }));
      await Promise.all([stopWatches(session.watches), revoke(threadKey, session)]);
    },

    stopAll: async () => {
      const sessions = Object.entries(get().byThread);
      set({ byThread: {} });
      await Promise.all(
        sessions.map(([key, session]) =>
          Promise.all([stopWatches(session.watches), revoke(key, session)]),
        ),
      );
    },

    moveThread: (fromKey, toThreadId) => {
      const session = get().byThread[fromKey];
      if (!session || get().byThread[toThreadId]) return;
      set((s) => ({ byThread: { ...without(s.byThread, fromKey), [toThreadId]: session } }));
      void grant(toThreadId, session).catch((error) =>
        logger.warn("focus terminal grant failed:", error),
      );
    },

    handleTrigger: (payload) => {
      const found = findSession(payload.watch_id);
      if (!found) return null;
      const [threadKey, session] = found;
      putWatch(threadKey, session, payload.watch_id, {
        lastTrigger: payload,
        lastTriggerAt: Date.now(),
      });
      void get().refreshPreview(payload.shell_id);
      return threadKey;
    },

    handleStopped: (payload) => {
      const found = findSession(payload.watch_id);
      if (!found) return false;
      const [threadKey, session] = found;
      putWatch(threadKey, session, payload.watch_id, {
        stopped: { reason: payload.reason, message: payload.message || null },
      });
      return true;
    },

    turnTerminals: (threadKey) => {
      const session = get().byThread[threadKey];
      if (!session) return [];
      return session.watches
        .filter((w) => w.stopped === null)
        .map((w) => ({
          shell_id: w.target.shellId,
          label: w.target.kind === "ssh" ? `${w.target.label} · SSH` : w.target.label,
          writable: session.exec && !w.revoked,
        }));
    },

    revokeShell: async (shellId) => {
      await invokeCmd(CMD.FOCUS_TERMINAL_REVOKE_SHELL, { shellId });
      set((s) => ({
        byThread: Object.fromEntries(
          Object.entries(s.byThread).map(([key, session]) => [
            key,
            {
              ...session,
              watches: session.watches.map((w) =>
                w.target.shellId === shellId ? { ...w, revoked: true } : w,
              ),
            },
          ]),
        ),
      }));
    },

    refreshPreview: async (shellId) => {
      try {
        const text = await invokeCmd(CMD.FOCUS_TERMINAL_EXCERPT, {
          shellId,
          maxLines: TERMINAL_PREVIEW_LINES,
        });
        set((s) => ({ previews: { ...s.previews, [shellId]: text } }));
      } catch (error) {
        logger.debug("focus terminal preview unavailable:", error);
        set((s) => ({ previews: without(s.previews, shellId) }));
      }
    },
  };
});
