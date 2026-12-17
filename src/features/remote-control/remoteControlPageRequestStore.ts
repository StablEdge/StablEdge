import { useEffect } from "react";
import { create } from "zustand";

/**
 * 别处请求打开一级页「远端控制」（设置 › 连接与账号里的问题列表、「打开远端控制」）。
 *
 * 和其他跨页请求一样只负责投递：切页由 `useCrossPageRequestNavigation` 完成，要打开哪个账号的
 * 详情由页面挂载后自己取走（页面此刻可能还没挂载）。递增序号让同一请求连发也能触发。
 */
interface RemoteControlPageRequestState {
  seq: number;
  /** 要直接打开详情的账号；`null` 只切页。 */
  accountId: string | null;
  request: (accountId: string | null) => void;
  take: () => string | null;
}

export const useRemoteControlPageRequestStore = create<RemoteControlPageRequestState>(
  (set, get) => ({
    seq: 0,
    accountId: null,
    request: (accountId) => set((s) => ({ seq: s.seq + 1, accountId })),
    take: () => {
      const { accountId } = get();
      if (accountId !== null) set({ accountId: null });
      return accountId;
    },
  }),
);

export function requestRemoteControlPage(accountId: string | null = null): void {
  useRemoteControlPageRequestStore.getState().request(accountId);
}

/** 页面侧：有待打开的账号就交给 `open`，取走即清。 */
export function useRemoteControlOpenRequest(open: (accountId: string) => void): void {
  const seq = useRemoteControlPageRequestStore((s) => s.seq);
  useEffect(() => {
    const accountId = useRemoteControlPageRequestStore.getState().take();
    if (accountId) open(accountId);
  }, [seq, open]);
}
