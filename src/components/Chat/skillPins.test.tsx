import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_COMPOSER_PINNED_SKILLS,
  orderSkillsByPins,
  parsePinnedSkills,
  togglePinnedSkill,
  useSkillPins,
} from "./skillPins";

const names = (list: { name: string }[]) => list.map((s) => s.name);
const skills = ["a", "b", "c", "d", "e"].map((name) => ({ name }));

describe("parsePinnedSkills", () => {
  it("缺失、坏 JSON、非数组都当作没有置顶", () => {
    expect(parsePinnedSkills(undefined)).toEqual([]);
    expect(parsePinnedSkills("{oops")).toEqual([]);
    expect(parsePinnedSkills('{"a":1}')).toEqual([]);
  });

  it("只保留非空字符串并去重", () => {
    expect(parsePinnedSkills('["pdf", 3, "", "pdf", null, "pptx"]')).toEqual(["pdf", "pptx"]);
  });
});

describe("togglePinnedSkill", () => {
  it("没置顶的追加，已置顶的移除", () => {
    expect(togglePinnedSkill(["a"], "b")).toEqual(["a", "b"]);
    expect(togglePinnedSkill(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("orderSkillsByPins", () => {
  it("置顶的排最前，组内保持原顺序（不按置顶先后）", () => {
    expect(names(orderSkillsByPins(skills, new Set(["d", "b"])))).toEqual([
      "b",
      "d",
      "a",
      "c",
      "e",
    ]);
  });

  it("已不存在的技能名被忽略；没有置顶时原样返回", () => {
    expect(names(orderSkillsByPins(skills, new Set(["gone", "c"])))).toEqual([
      "c",
      "a",
      "b",
      "d",
      "e",
    ]);
    expect(names(orderSkillsByPins(skills, new Set()))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("过滤后再排：被过滤掉的置顶项不出现", () => {
    const filtered = skills.filter((s) => s.name !== "d");
    expect(names(orderSkillsByPins(filtered, new Set(["d", "e"])))).toEqual(["e", "a", "b", "c"]);
  });
});

describe("useSkillPins 持久化", () => {
  beforeEach(() => {
    useUiPreferences.setState({ values: {} });
  });

  it("切换后按技能名数组写进 UI 偏好", () => {
    const { result } = renderHook(() => useSkillPins());
    act(() => result.current.toggle("pdf"));
    act(() => result.current.toggle("pptx"));
    expect(JSON.parse(useUiPreferences.getState().values[PREF_KEY_COMPOSER_PINNED_SKILLS])).toEqual(
      ["pdf", "pptx"],
    );
    expect(result.current.pinned.has("pptx")).toBe(true);
  });

  it("读取已持久化的置顶（含已不存在 / 非法项）", () => {
    useUiPreferences.setState({
      values: { [PREF_KEY_COMPOSER_PINNED_SKILLS]: '["pdf", 7, "gone"]' },
    });
    const { result } = renderHook(() => useSkillPins());
    expect([...result.current.pinned]).toEqual(["pdf", "gone"]);
    expect(names(orderSkillsByPins(skills, result.current.pinned))).toEqual(names(skills));
  });
});
