import type { ComponentProps, PointerEvent } from "react";
import { CATALOG_CARD_CELL_CLASS } from "../../components/Skills/catalogCardStyles";
import { LoadedSkillCard } from "./LoadedSkillCard";
import {
  LOADED_SKILL_ITEM_ATTR,
  SKILL_DRAGGING_CLASS,
  SKILL_DROP_KIND,
  SKILL_DROP_OK_CLASS,
} from "./skillBundleConstants";
import { dropHighlightsSkill, dropTargetAttrs, useSkillDragStore } from "./skillDrop";
import { useLoadedSkillItem, type LoadedSkillMenuState } from "./useLoadedSkillSelection";

type SelectableLoadedSkillProps = Omit<ComponentProps<typeof LoadedSkillCard>, "selected"> & {
  onMenu: (menu: LoadedSkillMenuState) => void;
  /** 卡片上按下：交给列表的拖拽（`useSkillCardDrag.start`）。 */
  onDragStart: (skillUuid: string, event: PointerEvent<HTMLElement>) => void;
};

/**
 * 已装载卡片外包一层接 Ctrl / ⌘ + 点击、右键与拖拽；卡片本身的点击、按钮照旧。
 * 有 uuid 的卡片既能拖，也是落点（散装卡 = 新建合集，合集成员卡 = 并入它的合集）。
 */
export function SelectableLoadedSkill({
  onMenu,
  onDragStart,
  ...cardProps
}: SelectableLoadedSkillProps) {
  const item = useLoadedSkillItem(cardProps.skill, onMenu);
  const uuid = item.uuid;
  const dropOver = useSkillDragStore((s) => uuid !== null && dropHighlightsSkill(s.drag, uuid));
  const dragging = useSkillDragStore(
    (s) => uuid !== null && s.drag?.skillUuids.includes(uuid) === true,
  );
  // 外包层是网格格子（`CATALOG_CARD_CELL_CLASS`），卡片才跟着网格行高撑满，同排等高。
  const className = [
    CATALOG_CARD_CELL_CLASS,
    dropOver && SKILL_DROP_OK_CLASS,
    dragging && SKILL_DRAGGING_CLASS,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      {...{ [LOADED_SKILL_ITEM_ATTR]: "" }}
      {...(uuid ? dropTargetAttrs(SKILL_DROP_KIND.skill, uuid) : {})}
      data-testid={`loaded-skill-${cardProps.skill.name}`}
      data-drop-over={dropOver ? "true" : undefined}
      className={className}
      onClickCapture={item.onClickCapture}
      onContextMenu={item.onContextMenu}
      onPointerDown={uuid ? (event) => onDragStart(uuid, event) : undefined}
    >
      <LoadedSkillCard {...cardProps} selected={item.selected} />
    </div>
  );
}
