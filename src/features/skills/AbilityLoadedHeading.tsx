import type { ReactNode } from "react";

/** 「已装载 › 全部」里各能力域区块的标题行（技能 / MCP / 以后的 CLI 共用）。 */
export const ABILITY_LOADED_HEADING_CLASS =
  "flex items-center gap-2 text-body font-medium text-fg-secondary";
/** 标题图标尺寸。 */
export const ABILITY_LOADED_HEADING_ICON_SIZE = 16;

export function AbilityLoadedHeading({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <div className={ABILITY_LOADED_HEADING_CLASS}>
      {icon} {label}
    </div>
  );
}
