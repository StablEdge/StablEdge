/**
 * 专注中的远程投送（运行时）。随 `focusStore` 的开始 / 结束 / 草稿并入一起走：
 *
 * - 开始专注时把会话绑到这条对话（宿主 `focus_remote_bind`），结束即解绑，会话恢复普通远程对话；
 * - 草稿对话先用草稿键绑定，首次发送并入真实对话时换绑；
 * - 高危命令待确认时发一个一次性确认码，远端回码即批准，用一次或过期作废。
 */
import { create } from "zustand";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import {
  bindSenderIds,
  CONFIRM_CODE_TTL_MS,
  newConfirmCode,
  remoteActive,
  type FocusRemoteConfig,
} from "./focusRemote";

export interface PendingConfirm {
  code: string;
  approvalId: string;
  toolName: string;
  expiresAt: number;
}

export interface FocusRemoteSession {
  config: FocusRemoteConfig;
  confirms: PendingConfirm[];
  /** 最近一次往手机发失败的原因；发成功清掉。 */
  sendError: string | null;
}

interface FocusRemoteState {
  byThread: Record<string, FocusRemoteSession>;
  /** 没开远程投送时什么也不做；绑定失败抛给调用方。 */
  bindFor: (threadKey: string, config?: FocusRemoteConfig) => Promise<void>;
  unbindFor: (threadKey: string) => Promise<void>;
  unbindAll: () => Promise<void>;
  moveThread: (fromKey: string, toThreadId: string) => void;
  /** 往绑定的会话发一条；没绑定时不发，失败只记下不抛。 */
  send: (threadKey: string, text: string) => Promise<boolean>;
  issueConfirm: (threadKey: string, approvalId: string, toolName: string, now?: number) => string;
  /** 兑一个确认码：对得上且没过期就作废并返回它，否则 `null`。 */
  redeem: (threadKey: string, code: string, now?: number) => PendingConfirm | null;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _dropped, ...rest } = record;
  return rest;
}

function bind(threadKey: string, config: FocusRemoteConfig): Promise<void> {
  return invokeCmd(CMD.FOCUS_REMOTE_BIND, {
    threadKey,
    provider: config.provider,
    accountId: config.accountId,
    peerId: config.peerId,
    senders: bindSenderIds(config),
  });
}

function unbind(threadKey: string): Promise<unknown> {
  return invokeCmd(CMD.FOCUS_REMOTE_UNBIND, { threadKey }).catch((error) =>
    logger.warn("focus remote unbind failed:", error),
  );
}

export const useFocusRemoteStore = create<FocusRemoteState>()((set, get) => {
  const patch = (threadKey: string, change: Partial<FocusRemoteSession>) =>
    set((s) => {
      const session = s.byThread[threadKey];
      return session ? { byThread: { ...s.byThread, [threadKey]: { ...session, ...change } } } : s;
    });

  return {
    byThread: {},

    bindFor: async (threadKey, config) => {
      if (!remoteActive(config)) return;
      await bind(threadKey, config);
      set((s) => ({
        byThread: { ...s.byThread, [threadKey]: { config, confirms: [], sendError: null } },
      }));
    },

    unbindFor: async (threadKey) => {
      if (!get().byThread[threadKey]) return;
      set((s) => ({ byThread: without(s.byThread, threadKey) }));
      await unbind(threadKey);
    },

    unbindAll: async () => {
      const keys = Object.keys(get().byThread);
      set({ byThread: {} });
      await Promise.all(keys.map(unbind));
    },

    moveThread: (fromKey, toThreadId) => {
      const session = get().byThread[fromKey];
      if (!session || get().byThread[toThreadId]) return;
      set((s) => ({ byThread: { ...without(s.byThread, fromKey), [toThreadId]: session } }));
      void (async () => {
        await unbind(fromKey);
        try {
          await bind(toThreadId, session.config);
        } catch (error) {
          logger.warn("focus remote rebind failed:", error);
          patch(toThreadId, { sendError: errMsg(error) });
        }
      })();
    },

    send: async (threadKey, text) => {
      if (!get().byThread[threadKey] || !text.trim()) return false;
      try {
        await invokeCmd(CMD.FOCUS_REMOTE_SEND, { threadKey, text });
        patch(threadKey, { sendError: null });
        return true;
      } catch (error) {
        logger.warn("focus remote send failed:", error);
        patch(threadKey, { sendError: errMsg(error) });
        return false;
      }
    },

    issueConfirm: (threadKey, approvalId, toolName, now = Date.now()) => {
      const session = get().byThread[threadKey];
      if (!session) return "";
      const live = session.confirms.filter((c) => c.expiresAt > now);
      const code = newConfirmCode(new Set(live.map((c) => c.code)));
      patch(threadKey, {
        confirms: [...live, { code, approvalId, toolName, expiresAt: now + CONFIRM_CODE_TTL_MS }],
      });
      return code;
    },

    redeem: (threadKey, code, now = Date.now()) => {
      const session = get().byThread[threadKey];
      if (!session) return null;
      const hit = session.confirms.find((c) => c.code === code && c.expiresAt > now) ?? null;
      patch(threadKey, {
        confirms: session.confirms.filter((c) => c.code !== code && c.expiresAt > now),
      });
      return hit;
    },
  };
});
