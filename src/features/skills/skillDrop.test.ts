// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import { SKILL_DROP_KIND } from "./skillBundleConstants";
import {
  dropHighlightsBundle,
  dropHighlightsSkill,
  dropTargetAttrs,
  readDropTarget,
  resolveSkillDrop,
  type SkillDragState,
} from "./skillDrop";

function bundle(id: string, members: string[]): SkillBundleSummary {
  return {
    bundleId: id,
    name: id,
    kind: "manual",
    sourceType: "manual",
    sourceRef: "",
    installedAt: 0,
    members: members.map((uuid) => ({ skillUuid: uuid, skillName: uuid })),
    enabledCount: members.length,
    memberCount: members.length,
  } as unknown as SkillBundleSummary;
}

const KIT = bundle("kit", ["a", "b"]);
const DOCS = bundle("docs", ["c"]);
const BUNDLES = [KIT, DOCS];

const skillTarget = (id: string) => ({ kind: SKILL_DROP_KIND.skill, id });
const bundleTarget = (id: string) => ({ kind: SKILL_DROP_KIND.bundle, id });
const AREA = { kind: SKILL_DROP_KIND.area, id: "" };

describe("resolveSkillDrop", () => {
  it("散装卡拖到散装卡上：新建合集，带上两张", () => {
    expect(resolveSkillDrop(["x"], skillTarget("y"), BUNDLES)).toEqual({
      kind: "create",
      skillUuids: ["x", "y"],
    });
  });

  it("拖到合集或它的成员卡上：并入那个合集，已在里面的不再算", () => {
    expect(resolveSkillDrop(["x", "a"], bundleTarget("kit"), BUNDLES)).toEqual({
      kind: "add",
      bundle: KIT,
      skillUuids: ["x"],
    });
    expect(resolveSkillDrop(["x"], skillTarget("c"), BUNDLES)).toEqual({
      kind: "add",
      bundle: DOCS,
      skillUuids: ["x"],
    });
    expect(resolveSkillDrop(["a", "b"], bundleTarget("kit"), BUNDLES).kind).toBe("none");
  });

  it("成员拖到空白处：按原合集分组移出；散装卡拖到空白处什么都不做", () => {
    expect(resolveSkillDrop(["a", "c", "x"], AREA, BUNDLES)).toEqual({
      kind: "remove",
      groups: [
        { bundle: KIT, skillUuids: ["a"] },
        { bundle: DOCS, skillUuids: ["c"] },
      ],
    });
    expect(resolveSkillDrop(["x"], AREA, BUNDLES).kind).toBe("none");
  });

  it("拖到自己身上、拖出列表外、合集已不存在：什么都不做", () => {
    expect(resolveSkillDrop(["x", "y"], skillTarget("y"), BUNDLES).kind).toBe("none");
    expect(resolveSkillDrop(["x"], null, BUNDLES).kind).toBe("none");
    expect(resolveSkillDrop(["x"], bundleTarget("gone"), BUNDLES).kind).toBe("none");
    expect(resolveSkillDrop([], AREA, BUNDLES).kind).toBe("none");
  });
});

describe("落点读取与高亮", () => {
  it("从指针下的元素往上找最近的落点", () => {
    const area = document.createElement("div");
    const card = document.createElement("div");
    const inner = document.createElement("span");
    for (const [key, value] of Object.entries(dropTargetAttrs(SKILL_DROP_KIND.area))) {
      area.setAttribute(key, value);
    }
    for (const [key, value] of Object.entries(dropTargetAttrs(SKILL_DROP_KIND.skill, "u-1"))) {
      card.setAttribute(key, value);
    }
    card.append(inner);
    area.append(card);
    expect(readDropTarget(inner)).toEqual({ kind: "skill", id: "u-1" });
    expect(readDropTarget(area)).toEqual({ kind: "area", id: "" });
    expect(readDropTarget(document.createElement("p"))).toBeNull();
    expect(readDropTarget(null)).toBeNull();
  });

  it("只有能落下时才高亮：新建高亮目标卡，并入高亮目标合集", () => {
    const base = { skillUuids: ["x"], x: 0, y: 0 };
    const creating: SkillDragState = {
      ...base,
      over: skillTarget("y"),
      action: { kind: "create", skillUuids: ["x", "y"] },
    };
    const adding: SkillDragState = {
      ...base,
      over: skillTarget("c"),
      action: { kind: "add", bundle: DOCS, skillUuids: ["x"] },
    };
    const idle: SkillDragState = { ...base, over: skillTarget("x"), action: { kind: "none" } };
    expect(dropHighlightsSkill(creating, "y")).toBe(true);
    expect(dropHighlightsSkill(adding, "c")).toBe(false);
    expect(dropHighlightsSkill(idle, "x")).toBe(false);
    expect(dropHighlightsBundle(adding, "docs")).toBe(true);
    expect(dropHighlightsBundle(creating, "docs")).toBe(false);
    expect(dropHighlightsBundle(null, "docs")).toBe(false);
  });
});
