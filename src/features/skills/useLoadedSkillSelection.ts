/**
 * 「已装载」页接入通用多选（`shared/ui/selection`）的薄适配：Ctrl / ⌘ + 点击切换选中，
 * 普通点击清空选区后照常打开；右键时决定批量对象。选区按 Skill uuid 记，任何来源都能选
 * （用户 11-18）；Ctrl / ⌘ + 点击不管能不能选都不会落回普通点击。
 */
import { useState, type MouseEvent } from "react";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import {
  batchIdsFor,
  createSelectionStore,
  isSelectionToggleClick,
  useSelectionClearTriggers,
} from "../../shared/ui/selection";
import type { PointerAnchor } from "../../shared/ui/overlay";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import {
  LOADED_SKILL_AREA_SELECTOR,
  LOADED_SKILL_ITEM_SELECTOR,
  LOADED_SKILL_SELECTION_SCOPE,
} from "./skillBundleConstants";
import { skillCanJoinBundle } from "./skillBundles";
import { useSkillDragStore } from "./skillDrop";

export const useLoadedSkillSelectionStore = createSelectionStore();

/** 右键菜单：落点与这次操作的 Skill uuid（多选时为整批）。 */
export interface LoadedSkillMenuState {
  anchor: PointerAnchor;
  skillUuids: string[];
}

/**
 * 菜单之后打开的弹窗：并入合集、从某个合集移出，或新建合集（「新建合集」按钮、
 * 卡片拖到卡片上；`skillUuids` 是预先勾上的 Skill）。
 */
export type LoadedSkillBatchDialog =
  | { kind: "merge"; skillUuids: string[] }
  | { kind: "remove"; skillUuids: string[]; bundle: SkillBundleSummary }
  | { kind: "create"; skillUuids: string[] };

/** 列表宿主挂一次：菜单 / 弹窗状态，以及 Esc、点空白、卸载时清空选区。 */
export function useLoadedSkillBatch() {
  const [menu, setMenu] = useState<LoadedSkillMenuState | null>(null);
  const [dialog, setDialog] = useState<LoadedSkillBatchDialog | null>(null);
  useSelectionClearTriggers(useLoadedSkillSelectionStore, {
    areaSelector: LOADED_SKILL_AREA_SELECTOR,
    itemSelector: LOADED_SKILL_ITEM_SELECTOR,
    // 拖动中的 Esc 只取消拖动，不清选区。
    suspendEsc: () =>
      menu !== null || dialog !== null || useSkillDragStore.getState().drag !== null,
  });
  return { menu, setMenu, dialog, setDialog };
}

/**
 * 单张 Skill 卡片的多选接线。任何来源都能多选、右键；万一没有 uuid（宿主还没登记），
 * Ctrl / ⌘ + 点击也只是被吞掉，不会打开详情。
 */
export function useLoadedSkillItem(
  skill: Pick<SkillInfo, "uuid">,
  onMenu: (menu: LoadedSkillMenuState) => void,
) {
  const uuid = skillCanJoinBundle(skill) ? (skill.uuid ?? null) : null;
  const selected = useLoadedSkillSelectionStore((s) => uuid !== null && s.ids.includes(uuid));

  const onClickCapture = (e: MouseEvent<HTMLElement>) => {
    const store = useLoadedSkillSelectionStore.getState();
    if (isSelectionToggleClick(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (uuid) store.toggle(uuid, LOADED_SKILL_SELECTION_SCOPE);
      return;
    }
    store.clear();
  };

  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (!uuid) return;
    e.preventDefault();
    const store = useLoadedSkillSelectionStore.getState();
    const batch = batchIdsFor(store, uuid);
    // 右键别的卡片：先清掉选区，只对这一张操作。
    if (batch.length === 1) store.clear();
    onMenu({ anchor: { x: e.clientX, y: e.clientY }, skillUuids: [...batch] });
  };

  return { uuid, selected, onClickCapture, onContextMenu };
}
