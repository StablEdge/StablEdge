import { useEffect } from "react";
import { create } from "zustand";

/**
 * 布局编辑页的开关。
 *
 * 只是临时 UI 状态（不落库）。抽成 store 而不是留在 `AppLayout` 的 useState：顶栏下拉、
 * 导览结束后的询问卡都要能把它打开，层层透传回调只会让 AppLayout 继续膨胀。
 */
interface LayoutEditState {
  editing: boolean;
  enter: () => void;
  exit: () => void;
  toggle: () => void;
}

export const useLayoutEditStore = create<LayoutEditState>((set) => ({
  editing: false,
  enter: () => set({ editing: true }),
  exit: () => set({ editing: false }),
  toggle: () => set((state) => ({ editing: !state.editing })),
}));

/** 订阅编辑态，并在离开对话页时复位，避免重回时仍停在编辑页。 */
export function useLayoutEditMode(isChatActive: boolean): boolean {
  const editing = useLayoutEditStore((s) => s.editing);
  useEffect(() => {
    if (!isChatActive) useLayoutEditStore.getState().exit();
  }, [isChatActive]);
  return editing;
}
