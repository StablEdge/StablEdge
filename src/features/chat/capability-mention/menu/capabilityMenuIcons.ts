/**
 * 「/」菜单里四类能力的图标：分类标签、分组标题、空态和行首共用。
 */
import {
  Blocks,
  Layers,
  Puzzle,
  Server,
  Terminal,
  type LucideIcon,
} from "../../../../shared/ui/icons";
import type { CapabilityMenuKind } from "./capabilityMenuRows";

export const CAPABILITY_MENU_KIND_ICON: Record<CapabilityMenuKind, LucideIcon> = {
  pack: Layers,
  skill: Puzzle,
  plugin: Blocks,
  mcp: Server,
  cli: Terminal,
};
