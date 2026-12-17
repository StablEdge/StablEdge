/** Me 左栏用量卡的展开状态（P-048）：默认收起，本机记住。 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../../../platform/storage";
import { scopedPersistStorage } from "../../../platform/scopedStorage";

interface MeUsageCardOpenState {
  open: boolean;
  toggle: () => void;
}

export const useMeUsageCardOpenStore = create<MeUsageCardOpenState>()(
  persist(
    (set) => ({
      open: false,
      toggle: () => set((state) => ({ open: !state.open })),
    }),
    {
      name: PERSIST_KEY.ME_USAGE_CARD_OPEN_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({ open: state.open }),
    },
  ),
);
