import { create } from "zustand";

interface NewFileDialogState {
  open: boolean;
  openDialog: () => void;
  closeDialog: () => void;
}

/** 全局新建文件弹窗状态；创建逻辑由弹窗组件读取 workspace / editor store 执行。 */
export const useNewFileDialogStore = create<NewFileDialogState>()((set) => ({
  open: false,
  openDialog: () => set({ open: true }),
  closeDialog: () => set({ open: false }),
}));
