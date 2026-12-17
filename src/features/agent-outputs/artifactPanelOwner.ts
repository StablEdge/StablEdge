import { createContext, useContext, useId } from "react";

/**
 * 产物窗口的归属：分屏时每一栏都挂着自己的入口和抽屉，窗口只在点开它的那一栏展开。
 * 对话栏用所在分组 id 提供归属，切换标签重挂抽屉后仍是同一栏；没有提供时退回组件自身的 id。
 */
const ArtifactPanelOwnerContext = createContext<string | null>(null);

export const ArtifactPanelOwnerProvider = ArtifactPanelOwnerContext.Provider;

/**
 * 只取上层提供的归属，没有时为 null（打开时不限定哪一栏）。
 * 对话里的「在产物栏查看」用它：没提供归属的地方退回自身 id 就对不上任何一栏的抽屉了。
 */
export function useScopedArtifactPanelOwner(): string | null {
  return useContext(ArtifactPanelOwnerContext);
}

export function useArtifactPanelOwner(): string {
  const scoped = useContext(ArtifactPanelOwnerContext);
  const local = useId();
  return scoped ?? local;
}
