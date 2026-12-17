/**
 * 输入框里的能力包裹按「当前」状态画：快照更新、档位切换、包裹新出现（插入 / 草稿回填 /
 * 粘贴）时逐个重算状态并重画。状态没变的包裹 `applyCapabilityChipState` 直接跳过，自己改 DOM
 * 引起的 MutationObserver 回调也就不会循环。技能包裹同理：停用的改虚线框 + circle-alert
 * （`applySkillChipState`）。
 */
import { useEffect, type RefObject } from "react";
import { SKILL_ATTR } from "../../../../components/Chat/chatInput";
import { applyCapabilityChipState } from "../ref/capabilityChip";
import { parseCapabilityRef } from "../ref/capabilityRef";
import {
  ensureCapabilitySnapshot,
  ensureCapabilityTools,
  useCapabilityLookup,
  type CapabilityLookup,
} from "../catalog/capabilitySnapshotStore";
import { capabilityStatusOf } from "../chip/capabilityStatus";
import { CAPABILITY_KIND, CAPABILITY_REF_DATA_ATTR } from "../ref/constants";
import {
  applySkillChipState,
  ensureSkillSnapshot,
  skillStatusOf,
  useSkillSnapshotStore,
  type SkillSnapshotState,
} from "../catalog/skillSnapshotStore";

/** 重画 `root` 里的全部技能包裹；返回包裹个数。 */
export function syncComposerSkillChips(root: HTMLElement, snapshot: SkillSnapshotState): number {
  const chips = root.querySelectorAll<HTMLElement>(`[${SKILL_ATTR}]`);
  for (const chip of chips) {
    const name = chip.getAttribute(SKILL_ATTR) ?? "";
    applySkillChipState(chip, skillStatusOf(name, snapshot).level);
  }
  return chips.length;
}

/** 重画 `root` 里的全部能力包裹；返回包裹个数。 */
export function syncComposerCapabilityChips(
  root: HTMLElement,
  lookup: CapabilityLookup,
  localAllowed: boolean,
): number {
  const chips = root.querySelectorAll<HTMLElement>(`[${CAPABILITY_REF_DATA_ATTR}]`);
  for (const chip of chips) {
    const ref = parseCapabilityRef(chip.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "");
    if (!ref) continue;
    const status = capabilityStatusOf(ref, lookup, localAllowed);
    applyCapabilityChipState(chip, status);
    const serverId = status.server?.serverId;
    if (ref.kind === CAPABILITY_KIND.MCP_TOOL && serverId && !lookup.toolsByServer[serverId]) {
      void ensureCapabilityTools(serverId);
    }
  }
  return chips.length;
}

export function useComposerCapabilitySync(
  editableRef: RefObject<HTMLElement | null>,
  localAllowed: boolean,
): void {
  const lookup = useCapabilityLookup();
  const skills = useSkillSnapshotStore((s) => s.skills);
  const skillsLoadedAt = useSkillSnapshotStore((s) => s.loadedAt);
  useEffect(() => {
    const root = editableRef.current;
    if (!root) return;
    const run = () => {
      if (syncComposerCapabilityChips(root, lookup, localAllowed) > 0) {
        void ensureCapabilitySnapshot();
      }
      if (syncComposerSkillChips(root, { skills, loadedAt: skillsLoadedAt }) > 0) {
        void ensureSkillSnapshot();
      }
    };
    run();
    const observer = new MutationObserver(run);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [editableRef, lookup, localAllowed, skills, skillsLoadedAt]);
}
