/**
 * 企业强制的通知隐私上限（系统通知方案第 8 节 D5、宿主 R9）：管理员规定「通知里最多显示到哪一档」，
 * 宿主取用户设置和这个上限里更严的那个；设置页据此锁住「通知里显示」并写「由企业管理员设置」。
 *
 * 这里只存当前上限，`null` 是不限（个人身份、没设）。由 `notifyPolicyReader` 按宿主的只读命令
 * `notify_policy_get` 和事件 `notify_policy_changed`（R9）填进来。登出时清空。
 */
import { create } from "zustand";
import type { NotifyPreviewLevel } from "./osNotifyConstants";

interface NotifyPolicyState {
  previewMax: NotifyPreviewLevel | null;
  setPreviewMax: (level: NotifyPreviewLevel | null) => void;
  reset: () => void;
}

export const useNotifyPolicyStore = create<NotifyPolicyState>()((set) => ({
  previewMax: null,
  setPreviewMax: (previewMax) => set({ previewMax }),
  reset: () => set({ previewMax: null }),
}));
