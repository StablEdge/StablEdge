/**
 * 连接向导的开关：全应用只有一个向导（`ConnectWizardHost` 挂在主窗口），谁要连接外部平台都调
 * `openConnectWizard`。这里只记「现在有没有打开、带了什么请求」，向导自己的步骤状态在组件里。
 */
import { create } from "zustand";
import type { ConnectWizardRequest } from "./connectWizardModel";

interface ConnectWizardState {
  request: ConnectWizardRequest | null;
  /** 每打开一次加一：同一个平台连着打开两次，向导也从头开始。 */
  serial: number;
  open: (request: ConnectWizardRequest) => void;
  close: () => void;
}

export const useConnectWizardStore = create<ConnectWizardState>()((set) => ({
  request: null,
  serial: 0,
  open: (request) => set((state) => ({ request, serial: state.serial + 1 })),
  close: () => set({ request: null }),
}));

/** 打开连接向导。已经开着时换成新的请求。 */
export function openConnectWizard(request: ConnectWizardRequest = {}): void {
  useConnectWizardStore.getState().open(request);
}

export function closeConnectWizard(): void {
  useConnectWizardStore.getState().close();
}
