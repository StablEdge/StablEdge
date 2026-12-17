import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { PERSIST_KEY } from "../platform/storage";
import { scopedPersistStorage } from "../platform/scopedStorage";

/**
 * 当前账号导入的界面字体家族。
 *
 * 必须走账号作用域存储：字体文件放在各账号自己的 `<user_root>/fonts`，
 * 记录放进全局的 `theme-storage` 会让换了账号还显示上一个人的字体。
 */
interface CustomFontState {
  /** 界面正在用这套字体。 */
  active: boolean;
  /** 字体家族名。空字符串表示这个账号还没有导入过。 */
  label: string;
  activate: (label: string) => void;
  deactivate: () => void;
  /** 字体文件已经不在了：连名字一起清掉。 */
  forget: () => void;
}

export const useCustomFontStore = create<CustomFontState>()(
  persist(
    (set) => ({
      active: false,
      label: "",
      activate: (label) => set({ active: true, label: label.slice(0, 80) }),
      deactivate: () => set({ active: false }),
      forget: () => set({ active: false, label: "" }),
    }),
    {
      name: PERSIST_KEY.CUSTOM_FONT_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: ({ active, label }) => ({ active, label }),
    },
  ),
);
