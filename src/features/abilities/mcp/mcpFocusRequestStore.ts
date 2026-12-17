import { create } from "zustand";

/**
 * 「到能力中心 › MCP 打开某个服务器」的跨页请求（对话里工具卡的「去设置」发起）。
 *
 * 投递规则同 `abilityFocusRequestStore`：`AppLayout` 看见请求就切到能力页，MCP 区块挂上后
 * 自己取走并清掉——发起时能力页往往还没挂载，切页一侧清早了请求就丢了。
 */
export interface McpFocusRequest {
  /** 服务器名（工具名 `mcp__<server>__<tool>` 里的那段）；为空时只落到 MCP 列表。 */
  serverName: string;
  /** 递增序号：同一服务器连点两次也要重新打开。 */
  seq: number;
}

interface McpFocusRequestState {
  request: McpFocusRequest | null;
  requestFocus: (serverName: string) => void;
  clearRequest: () => void;
}

export const useMcpFocusRequestStore = create<McpFocusRequestState>((set, get) => ({
  request: null,
  requestFocus: (serverName) =>
    set({ request: { serverName: serverName.trim(), seq: (get().request?.seq ?? 0) + 1 } }),
  clearRequest: () => set({ request: null }),
}));

export function requestMcpServerFocus(serverName: string): void {
  useMcpFocusRequestStore.getState().requestFocus(serverName);
}
