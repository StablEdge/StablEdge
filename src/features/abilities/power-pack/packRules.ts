/**
 * 功力包在界面上的几条规则（与宿主 `commands/power_pack/rules.rs` 同口径，宿主是最终裁决）。
 */
import { create } from "zustand";
import { PACK_NAME_MAX_CHARS } from "../../chat/power-pack/constants";

/** 复制时的新名字：`<原名><后缀>`，超长时截原名，保证不超过名字上限。 */
export function duplicatePackName(name: string, suffix: string): string {
  const room = Math.max(0, PACK_NAME_MAX_CHARS - Array.from(suffix).length);
  return `${Array.from(name).slice(0, room).join("")}${suffix}`;
}

interface PackFocusState {
  /** 对话里双击功力包包裹后要定位的包；能力页高亮这张卡。 */
  packId: string | null;
  focus: (packId: string | null) => void;
}

export const usePackFocusStore = create<PackFocusState>((set) => ({
  packId: null,
  focus: (packId) => set({ packId }),
}));
