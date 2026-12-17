import { create } from "zustand";

export interface LinkPickerRequest {
  threadId: string;
  x: number;
  y: number;
}

/**
 * 右键菜单触发的二级界面：解除全部确认、「设为…的从对话」选择列表。只在内存里。
 * ownerId 记下发起的标签栏，多栏同时挂载时只由那一栏渲染。
 */
interface MasterSlaveDialogState {
  ownerId: string | null;
  confirmUnlinkAll: string | null;
  linkPicker: LinkPickerRequest | null;
  askUnlinkAll: (ownerId: string, masterId: string) => void;
  openLinkPicker: (ownerId: string, request: LinkPickerRequest) => void;
  close: () => void;
}

export const useMasterSlaveDialogStore = create<MasterSlaveDialogState>()((set) => ({
  ownerId: null,
  confirmUnlinkAll: null,
  linkPicker: null,
  askUnlinkAll: (ownerId, masterId) =>
    set({ ownerId, confirmUnlinkAll: masterId, linkPicker: null }),
  openLinkPicker: (ownerId, request) =>
    set({ ownerId, linkPicker: request, confirmUnlinkAll: null }),
  close: () => set({ ownerId: null, confirmUnlinkAll: null, linkPicker: null }),
}));
