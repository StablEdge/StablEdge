import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { onScopedStorageChange, scopedPersistStorage } from "../../../platform/scopedStorage";

/** 主动发送：直接作为一条消息发出；引用：只写进输入框，用户补充后自己发。 */
export const SEND_MODES = ["send", "reference"] as const;
export type AnnotationSendMode = (typeof SEND_MODES)[number];

/** 全量：发全部（或全部待回复）标注；挑选：点高亮选几条再发，选一条就是单选。 */
export const SEND_SCOPES = ["all", "pick"] as const;
export type AnnotationSendScope = (typeof SEND_SCOPES)[number];

interface AnnotationSendState {
  mode: AnnotationSendMode;
  scope: AnnotationSendScope;
  /** 只发等 Agent 回复的对话串；已回复的不再重复发。 */
  pendingOnly: boolean;
  setMode: (mode: AnnotationSendMode) => void;
  setScope: (scope: AnnotationSendScope) => void;
  setPendingOnly: (pendingOnly: boolean) => void;
}

/** 发送设置按账号记住，所有 Markdown 预览共用一份。 */
export const useAnnotationSendStore = create<AnnotationSendState>()(
  persist(
    (set) => ({
      mode: "send",
      scope: "all",
      pendingOnly: true,
      setMode: (mode) => set({ mode }),
      setScope: (scope) => set({ scope }),
      setPendingOnly: (pendingOnly) => set({ pendingOnly }),
    }),
    {
      name: PERSIST_KEY.MD_ANNOTATION_SEND_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({
        mode: state.mode,
        scope: state.scope,
        pendingOnly: state.pendingOnly,
      }),
    },
  ),
);

onScopedStorageChange(PERSIST_KEY.MD_ANNOTATION_SEND_V1, () => {
  void useAnnotationSendStore.persist.rehydrate();
});
