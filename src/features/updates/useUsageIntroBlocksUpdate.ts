import { useIntroStore } from "../usage-intro/introStore";

/**
 * 新手导览进行中（含导览结束后的布局询问卡）时，更新提示先不出现。
 *
 * 导览遮罩层级高于普通模态窗，若同时出现会把更新提示整块盖住、键盘也被导览接管。
 * 这里只读导览状态做出现顺序的协调，不改导览本身：导览与询问卡都结束后，
 * 更新弹窗按原有的 modalOpen / presentPending 状态自动出现，强制更新同样只是延后。
 */
export function useUsageIntroBlocksUpdate(): boolean {
  return useIntroStore((state) => state.active || state.layoutPromptPending);
}
