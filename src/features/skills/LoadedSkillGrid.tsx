import type { ReactNode } from "react";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { ABILITY_CATALOG_GRID_CLASS } from "./AbilityCatalogPrimitives";
import { SkillPresentationsContext } from "./skillPresentationsContext";
import { useSkillPresentations } from "./useSkillPresentations";

type LoadedSkillGridProps = {
  skills: readonly Pick<SkillInfo, "name" | "dir_hash">[];
  children: ReactNode;
};

/** 已装载技能网格：按当前语言拉取展示元数据，下发给网格里的 `LoadedSkillCard`。 */
export function LoadedSkillGrid({ skills, children }: LoadedSkillGridProps) {
  const presentations = useSkillPresentations(skills);
  return (
    <SkillPresentationsContext.Provider value={presentations}>
      <div className={ABILITY_CATALOG_GRID_CLASS}>{children}</div>
    </SkillPresentationsContext.Provider>
  );
}
