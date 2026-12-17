/**
 * SSH 连接状态前端镜像。
 *
 * 宿主 `ConnectionManager` 经 `ssh_connection_state` 事件推送每个 profile 的
 * 连接状态（`connecting` / `connected` / `reconnecting` / `disconnected` /
 * `failed`，与 `remote/connection.rs::status` 对齐）；本 store 仅做
 * `profile_id → status` 的最新值缓存，供侧栏远程项目徽标等展示消费。
 */
import { create } from "zustand";
import { EVENT } from "../platform/events";
import { listenHostEvent, type UnlistenFn } from "../platform/listen";

/** 连接状态 wire 值（与宿主 `remote/connection.rs::status` 对齐）。 */
export const SSH_CONNECTION_STATUS = {
  CONNECTING: "connecting",
  CONNECTED: "connected",
  RECONNECTING: "reconnecting",
  DISCONNECTED: "disconnected",
  FAILED: "failed",
} as const;

interface SshConnectionState {
  /** profile_id → 最新连接状态；无记录表示从未尝试连接。 */
  statusByProfile: Record<string, string>;
  /** 订阅宿主事件（幂等；App 生命周期内只挂一次）。 */
  init: () => void;
}

let unlisten: Promise<UnlistenFn> | null = null;

export const useSshConnectionStore = create<SshConnectionState>()((set) => ({
  statusByProfile: {},

  init: () => {
    if (unlisten) return;
    unlisten = listenHostEvent(EVENT.HOST.SSH_CONNECTION_STATE, (e) => {
      set((s) => ({
        statusByProfile: {
          ...s.statusByProfile,
          [e.payload.profile_id]: e.payload.status,
        },
      }));
    });
  },
}));
