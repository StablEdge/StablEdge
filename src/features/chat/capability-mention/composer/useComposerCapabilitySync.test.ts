// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { CapabilityRef } from "../../../../entities/chat";
import { createCapabilityChip } from "../ref/capabilityChip";
import { CAPABILITY_CHIP_STATE_ATTR } from "../chip/capabilityChipStyles";
import { capabilityKey } from "../ref/capabilityRef";
import type { CapabilityLookup } from "../catalog/capabilitySnapshotStore";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { CAPABILITY_REASON, type CapabilityReason } from "../ref/constants";
import { SKILL_CHIP_STATE_ATTR, type SkillSnapshotState } from "../catalog/skillSnapshotStore";
import { syncComposerCapabilityChips, syncComposerSkillChips } from "./useComposerCapabilitySync";
import { SKILL_ATTR } from "../../../../components/Chat/chatInput";

const CLI: CapabilityRef = { kind: "cli", title: "gh", target: "gh" };

function lookupWith(reason: CapabilityReason | null): CapabilityLookup {
  const item: CapabilityItem = { ref: CLI, description: "", reason, notice: null };
  return {
    ready: true,
    items: new Map([[capabilityKey(CLI), item]]),
    toolsByServer: {},
    sources: { plugins: [], servers: [], cli: [] },
  };
}

function rootWithChip(): { root: HTMLDivElement; chip: HTMLSpanElement } {
  const root = document.createElement("div");
  const chip = createCapabilityChip(CLI);
  root.append("用 ", chip);
  return { root, chip };
}

describe("syncComposerCapabilityChips", () => {
  it("按当前状态重画：可用 → 停用变虚线框，状态没变时不重画", () => {
    const { root, chip } = rootWithChip();
    expect(syncComposerCapabilityChips(root, lookupWith(null), true)).toBe(1);
    expect(chip.getAttribute(CAPABILITY_CHIP_STATE_ATTR)).toBe("ok");
    syncComposerCapabilityChips(root, lookupWith(CAPABILITY_REASON.CLI_NOT_FOUND), true);
    expect(chip.getAttribute(CAPABILITY_CHIP_STATE_ATTR)).toBe("off:circleAlert");
    expect(chip.className).toContain("border-dashed");
    const label = chip.querySelector(".font-mono");
    syncComposerCapabilityChips(root, lookupWith(CAPABILITY_REASON.CLI_NOT_FOUND), true);
    expect(chip.querySelector(".font-mono")).toBe(label);
  });

  it("技能包裹：停用的变虚线框，重新启用后恢复；清单没读过或找不到的不动", () => {
    const root = document.createElement("div");
    const chip = document.createElement("span");
    chip.setAttribute(SKILL_ATTR, "old-notes");
    const other = document.createElement("span");
    other.setAttribute(SKILL_ATTR, "nowhere");
    root.append(chip, " ", other);
    const snapshot = (enabled: boolean): SkillSnapshotState => ({
      skills: [{ name: "old-notes", description: "", enabled, source: "upload" }],
      loadedAt: 1,
    });
    expect(syncComposerSkillChips(root, { skills: [], loadedAt: null })).toBe(2);
    expect(chip.hasAttribute(SKILL_CHIP_STATE_ATTR)).toBe(false);
    syncComposerSkillChips(root, snapshot(false));
    expect(chip.getAttribute(SKILL_CHIP_STATE_ATTR)).toBe("off");
    expect(chip.className).toContain("border-dashed");
    expect(other.hasAttribute(SKILL_CHIP_STATE_ATTR)).toBe(false);
    syncComposerSkillChips(root, snapshot(true));
    expect(chip.getAttribute(SKILL_CHIP_STATE_ATTR)).toBe("ok");
    expect(chip.className).not.toContain("border-dashed");
  });

  it("档位不给本地能力时 CLI 包裹按模式拦截画", () => {
    const { root, chip } = rootWithChip();
    syncComposerCapabilityChips(root, lookupWith(null), false);
    expect(chip.getAttribute(CAPABILITY_CHIP_STATE_ATTR)).toBe("off:circleAlert");
    syncComposerCapabilityChips(root, lookupWith(null), true);
    expect(chip.getAttribute(CAPABILITY_CHIP_STATE_ATTR)).toBe("ok");
  });
});
