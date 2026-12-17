/**
 * 技能清单的共享快照：技能包裹（输入框 / 已发气泡）按「当前」状态画，悬停卡写来源与状态。
 *
 * - 包裹首次出现或悬停卡打开时调 {@link ensureSkillSnapshot}：没读过或超过
 *   {@link SKILL_SNAPSHOT_TTL_MS} 才重读，同一时刻只有一个请求在路上；读失败保持「没读过」；
 * - 快照只有名字、描述、启用状态与来源键，不读也不存技能正文；
 * - 停用的包裹改虚线框 + circle-alert（稿第 2 节）；清单里找不到的不画虚线框（气泡里任何 `#词`
 *   都会解析成技能包裹，找不到不一定是卸载了），悬停卡写「已停用或已卸载」。
 */
import { useEffect } from "react";
import { create } from "zustand";
import {
  CHIP_EDITABLE_CLASS,
  CHIP_OFF_CLASS,
  CHIP_SKILL_CLASS,
} from "../../../../components/Chat/chatInput/chatInputClasses";
import { loadSkillCatalog, type SkillCatalogEntry } from "../../../../components/Chat/chatHelpers";
import { logger } from "../../../../platform/log";
import {
  CAP_CHIP_ICON_CLASS,
  CAP_STATUS_ICON_CLASS,
  capabilityIconSvg,
} from "../chip/capabilityChipStyles";

/** 快照的有效期：过了这么久，下一次悬停 / 新包裹出现时重读。 */
export const SKILL_SNAPSHOT_TTL_MS = 30_000;
/** 输入框技能包裹在 DOM 上的状态标记（`ok` / `off`）。 */
export const SKILL_CHIP_STATE_ATTR = "data-skill-state";
/** 停用态尾部图标的标记（恢复可用时按它摘掉）。 */
const SKILL_STATE_ICON_ATTR = "data-skill-state-icon";

export type SkillChipLevel = "ok" | "off";

export interface SkillChipStatus {
  level: SkillChipLevel;
  /** disabled = 清单里有但停用了；missing = 清单读过但没有这个技能；null = 可用或还没读过。 */
  reason: "disabled" | "missing" | null;
  skill: SkillCatalogEntry | null;
}

export interface SkillSnapshotState {
  skills: SkillCatalogEntry[];
  /** 最近一次读取完成的时刻；null = 还没读过（或读失败）。 */
  loadedAt: number | null;
}

const EMPTY_STATE: SkillSnapshotState = { skills: [], loadedAt: null };

export const useSkillSnapshotStore = create<SkillSnapshotState>(() => EMPTY_STATE);

let inflight: Promise<void> | null = null;

/** 没读过或已过期时重读技能清单；并发调用共用同一个请求。 */
export function ensureSkillSnapshot(now: number = Date.now()): Promise<void> {
  const { loadedAt } = useSkillSnapshotStore.getState();
  if (loadedAt !== null && now - loadedAt < SKILL_SNAPSHOT_TTL_MS) return Promise.resolve();
  if (inflight) return inflight;
  inflight = loadSkillCatalog()
    .then(
      (skills) => useSkillSnapshotStore.setState({ skills, loadedAt: Date.now() }),
      (error: unknown) =>
        logger.warn("[skill-snapshot] list skills failed", { error: String(error) }),
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 测试用：清空快照与在途请求。 */
export function resetSkillSnapshot(): void {
  inflight = null;
  useSkillSnapshotStore.setState(EMPTY_STATE, true);
}

export function skillStatusOf(name: string, state: SkillSnapshotState): SkillChipStatus {
  if (state.loadedAt === null) return { level: "ok", reason: null, skill: null };
  const skill = state.skills.find((entry) => entry.name === name) ?? null;
  if (!skill) return { level: "ok", reason: "missing", skill: null };
  return skill.enabled
    ? { level: "ok", reason: null, skill }
    : { level: "off", reason: "disabled", skill };
}

/** 订阅快照（首次用到时触发读取）并给出某个技能的当前状态。 */
export function useSkillChipStatus(name: string): SkillChipStatus {
  const skills = useSkillSnapshotStore((s) => s.skills);
  const loadedAt = useSkillSnapshotStore((s) => s.loadedAt);
  useEffect(() => {
    void ensureSkillSnapshot();
  }, []);
  return skillStatusOf(name, { skills, loadedAt });
}

/** 输入框技能包裹：按状态改 class 与尾部图标（状态没变时什么都不做）；返回是否重画了。 */
export function applySkillChipState(chip: HTMLElement, level: SkillChipLevel): boolean {
  if ((chip.getAttribute(SKILL_CHIP_STATE_ATTR) ?? "ok") === level) return false;
  chip.setAttribute(SKILL_CHIP_STATE_ATTR, level);
  chip.querySelector(`[${SKILL_STATE_ICON_ATTR}]`)?.remove();
  if (level === "off") {
    chip.className = `${CHIP_OFF_CLASS} ${CHIP_EDITABLE_CLASS}`;
    const icon = document.createElement("span");
    icon.setAttribute(SKILL_STATE_ICON_ATTR, "");
    icon.className = CAP_STATUS_ICON_CLASS;
    icon.innerHTML = capabilityIconSvg("circleAlert", CAP_CHIP_ICON_CLASS);
    chip.append(icon);
  } else {
    chip.className = `${CHIP_SKILL_CLASS} ${CHIP_EDITABLE_CLASS}`;
  }
  return true;
}
