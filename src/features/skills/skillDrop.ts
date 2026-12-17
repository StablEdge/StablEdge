/**
 * 已装载页卡片拖拽的落点与结果（纯函数 + 拖拽状态）。拖动本身见 `useSkillCardDrag`。
 *
 * - 拖到散装 Skill 卡上：新建合集（弹窗预先勾好拖的卡和目标卡，只需起名）；
 * - 拖到合集堆叠卡 / 展开区，或合集里的某张成员卡上：直接并入这个合集；
 * - 合集成员拖到已装载区的空白处：移出各自的合集（Skill 保留，变回散装）。
 */
import { create } from "zustand";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import {
  SKILL_DROP_ID_ATTR,
  SKILL_DROP_KIND,
  SKILL_DROP_KIND_ATTR,
  SKILL_DROP_SELECTOR,
  type SkillDropKind,
} from "./skillBundleConstants";

export interface SkillDropTarget {
  kind: SkillDropKind;
  /** Skill uuid / 合集 id；空白区为空串。 */
  id: string;
}

export interface SkillDropRemoveGroup {
  bundle: SkillBundleSummary;
  skillUuids: string[];
}

export type SkillDropAction =
  | { kind: "none" }
  | { kind: "create"; skillUuids: string[] }
  | { kind: "add"; bundle: SkillBundleSummary; skillUuids: string[] }
  | { kind: "remove"; groups: SkillDropRemoveGroup[] };

export interface SkillDragState {
  /** 这次拖动带着的 Skill（多选时为整批）。 */
  skillUuids: string[];
  x: number;
  y: number;
  over: SkillDropTarget | null;
  action: SkillDropAction;
}

/** 拖动中的状态：卡片按自己是不是落点订阅高亮，影子标签订阅位置。 */
export const useSkillDragStore = create<{ drag: SkillDragState | null }>(() => ({ drag: null }));

const NO_DROP: SkillDropAction = { kind: "none" };
const DROP_KINDS: readonly string[] = Object.values(SKILL_DROP_KIND);

function isDropKind(value: string | null): value is SkillDropKind {
  return value !== null && DROP_KINDS.includes(value);
}

/** 落点元素上要挂的 DOM 标记。 */
export function dropTargetAttrs(kind: SkillDropKind, id = ""): Record<string, string> {
  return { [SKILL_DROP_KIND_ATTR]: kind, [SKILL_DROP_ID_ATTR]: id };
}

/** 指针下的元素往上找最近的落点（成员卡在合集展开区里，先命中成员卡）。 */
export function readDropTarget(element: Element | null): SkillDropTarget | null {
  const host = element?.closest(SKILL_DROP_SELECTOR);
  if (!host) return null;
  const kind = host.getAttribute(SKILL_DROP_KIND_ATTR);
  if (!isDropKind(kind)) return null;
  return { kind, id: host.getAttribute(SKILL_DROP_ID_ATTR) ?? "" };
}

function memberSet(bundle: SkillBundleSummary): Set<string> {
  return new Set(bundle.members.map((member) => member.skillUuid));
}

function addTo(bundle: SkillBundleSummary, dragged: readonly string[]): SkillDropAction {
  const members = memberSet(bundle);
  const skillUuids = dragged.filter((uuid) => !members.has(uuid));
  return skillUuids.length > 0 ? { kind: "add", bundle, skillUuids } : NO_DROP;
}

function removeFromBundles(
  dragged: readonly string[],
  bundles: readonly SkillBundleSummary[],
): SkillDropAction {
  const groups = bundles.flatMap((bundle) => {
    const members = memberSet(bundle);
    const skillUuids = dragged.filter((uuid) => members.has(uuid));
    return skillUuids.length > 0 ? [{ bundle, skillUuids }] : [];
  });
  return groups.length > 0 ? { kind: "remove", groups } : NO_DROP;
}

/** 拖着 `dragged` 落在 `target` 上会发生什么；什么都不会发生时为 `none`（不高亮、松手无操作）。 */
export function resolveSkillDrop(
  dragged: readonly string[],
  target: SkillDropTarget | null,
  bundles: readonly SkillBundleSummary[],
): SkillDropAction {
  if (!target || dragged.length === 0) return NO_DROP;
  if (target.kind === SKILL_DROP_KIND.area) return removeFromBundles(dragged, bundles);
  if (target.kind === SKILL_DROP_KIND.bundle) {
    const bundle = bundles.find((item) => item.bundleId === target.id);
    return bundle ? addTo(bundle, dragged) : NO_DROP;
  }
  if (dragged.includes(target.id)) return NO_DROP;
  const owner = bundles.find((bundle) => memberSet(bundle).has(target.id));
  return owner ? addTo(owner, dragged) : { kind: "create", skillUuids: [...dragged, target.id] };
}

/** 这张散装卡是不是「新建合集」的落点。 */
export function dropHighlightsSkill(drag: SkillDragState | null, skillUuid: string): boolean {
  if (!drag || drag.action.kind !== "create") return false;
  return drag.over?.kind === SKILL_DROP_KIND.skill && drag.over.id === skillUuid;
}

/** 这个合集是不是「并入」的目标（指针在堆叠卡、展开区或它的成员卡上）。 */
export function dropHighlightsBundle(drag: SkillDragState | null, bundleId: string): boolean {
  const action = drag?.action;
  return action?.kind === "add" && action.bundle.bundleId === bundleId;
}
