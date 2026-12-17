// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillCatalogEntry } from "../../../../components/Chat/chatHelpers";

const mocks = vi.hoisted(() => ({ loadSkillCatalog: vi.fn() }));

vi.mock("../../../../components/Chat/chatHelpers", () => ({
  loadSkillCatalog: mocks.loadSkillCatalog,
}));

import {
  SKILL_CHIP_STATE_ATTR,
  SKILL_SNAPSHOT_TTL_MS,
  applySkillChipState,
  ensureSkillSnapshot,
  resetSkillSnapshot,
  skillStatusOf,
  useSkillSnapshotStore,
} from "./skillSnapshotStore";

// 虚构的普通技能；来源标成企业只是测试数据。
const CATALOG: SkillCatalogEntry[] = [
  { name: "weekly-notes", description: "周报整理", enabled: true, source: "enterprise_managed" },
  { name: "old-notes", description: "旧笔记", enabled: false, source: "upload" },
];

beforeEach(() => {
  resetSkillSnapshot();
  mocks.loadSkillCatalog.mockReset();
});

describe("ensureSkillSnapshot", () => {
  it("并发调用共用一个请求；有效期内不重读，过期后重读", async () => {
    mocks.loadSkillCatalog.mockResolvedValue(CATALOG);
    await Promise.all([ensureSkillSnapshot(), ensureSkillSnapshot()]);
    expect(mocks.loadSkillCatalog).toHaveBeenCalledTimes(1);
    const { loadedAt, skills } = useSkillSnapshotStore.getState();
    expect(skills).toEqual(CATALOG);
    expect(loadedAt).not.toBeNull();
    await ensureSkillSnapshot((loadedAt ?? 0) + SKILL_SNAPSHOT_TTL_MS - 1);
    expect(mocks.loadSkillCatalog).toHaveBeenCalledTimes(1);
    await ensureSkillSnapshot((loadedAt ?? 0) + SKILL_SNAPSHOT_TTL_MS + 1);
    expect(mocks.loadSkillCatalog).toHaveBeenCalledTimes(2);
  });

  it("读失败保持「没读过」，下一次再读", async () => {
    mocks.loadSkillCatalog.mockRejectedValueOnce(new Error("host down"));
    await ensureSkillSnapshot();
    expect(useSkillSnapshotStore.getState().loadedAt).toBeNull();
    mocks.loadSkillCatalog.mockResolvedValueOnce(CATALOG);
    await ensureSkillSnapshot();
    expect(useSkillSnapshotStore.getState().skills).toEqual(CATALOG);
  });
});

describe("skillStatusOf", () => {
  it("没读过按可用；停用的为 off；清单里没有的仍画可用、原因记 missing", () => {
    expect(skillStatusOf("old-notes", { skills: [], loadedAt: null })).toEqual({
      level: "ok",
      reason: null,
      skill: null,
    });
    const state = { skills: CATALOG, loadedAt: 1 };
    expect(skillStatusOf("weekly-notes", state)).toMatchObject({ level: "ok", reason: null });
    expect(skillStatusOf("old-notes", state)).toMatchObject({ level: "off", reason: "disabled" });
    expect(skillStatusOf("nowhere", state)).toEqual({
      level: "ok",
      reason: "missing",
      skill: null,
    });
  });
});

describe("applySkillChipState", () => {
  it("停用改虚线框并补 circle-alert；状态没变不重画；恢复可用时摘掉图标", () => {
    const chip = document.createElement("span");
    chip.textContent = "#old-notes";
    expect(applySkillChipState(chip, "ok")).toBe(false);
    expect(applySkillChipState(chip, "off")).toBe(true);
    expect(chip.getAttribute(SKILL_CHIP_STATE_ATTR)).toBe("off");
    expect(chip.className).toContain("border-dashed");
    expect(chip.querySelectorAll("[data-skill-state-icon] svg")).toHaveLength(1);
    expect(applySkillChipState(chip, "off")).toBe(false);
    expect(chip.querySelectorAll("[data-skill-state-icon]")).toHaveLength(1);
    expect(applySkillChipState(chip, "ok")).toBe(true);
    expect(chip.className).not.toContain("border-dashed");
    expect(chip.querySelector("[data-skill-state-icon]")).toBeNull();
    expect(chip.textContent).toBe("#old-notes");
  });
});
