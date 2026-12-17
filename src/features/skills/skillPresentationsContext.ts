import { createContext, useContext } from "react";
import type { SkillPresentation, SkillPresentationMap } from "./skillPresentation";

const EMPTY: SkillPresentationMap = new Map();

/** 已装载网格拉到的展示元数据；卡片按 name 自取，页面组件不必逐张透传。 */
export const SkillPresentationsContext = createContext<SkillPresentationMap>(EMPTY);

export function useSkillPresentationFor(name: string): SkillPresentation | undefined {
  return useContext(SkillPresentationsContext).get(name);
}
