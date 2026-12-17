import { create } from "zustand";
import type { AbilityKind } from "./abilityHighlightStore";

/**
 * 「到能力页定位某个已装载的技能 / 插件 / CLI」的跨页请求（顶部搜索点中结果、对话里双击能力
 * 包裹时发起）。`all` 只落到「已装载」的全部能力域（「/」菜单的「管理能力」）。
 *
 * 和 `abilityInstallRequestStore` 同一套投递规则：`AppLayout` 看见请求就切到能力页，
 * 能力页挂上后自己取走并清掉——发起时能力页往往还没挂载，切页一侧清早了请求就丢了。
 */
export type AbilityFocusKind = AbilityKind | "cli" | "pack" | "all";

export interface AbilityFocusRequest {
  kind: AbilityFocusKind;
  /** 技能是 name，插件是 pluginId，CLI 是登记名，功力包是 packId；为空时只落到对应能力域。 */
  id: string;
}

interface AbilityFocusRequestState {
  request: AbilityFocusRequest | null;
  requestFocus: (request: AbilityFocusRequest) => void;
  clearRequest: () => void;
}

export const useAbilityFocusRequestStore = create<AbilityFocusRequestState>((set) => ({
  request: null,
  requestFocus: (request) => {
    set({ request: { kind: request.kind, id: request.id.trim() } });
  },
  clearRequest: () => set({ request: null }),
}));

export function requestAbilityFocus(kind: AbilityFocusKind, id: string): void {
  useAbilityFocusRequestStore.getState().requestFocus({ kind, id });
}
