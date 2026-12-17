import { describe, expect, it } from "vitest";
import type { AgentOutputRow, IssueRecord } from "../../../generated/commands";
import type { Thread } from "../../../entities/chat/coreTypes";
import { EXAMPLE_PRESETS, pickPresets, type PresetContext } from "./presets";
import { countOpenIssues, countOtherThreads, recentArtifactName } from "./presetConditions";

const NOW_MS = Date.UTC(2026, 10, 18, 12);
const DAY_S = 24 * 60 * 60;
const nowS = NOW_MS / 1000;

const idle: PresetContext = {
  otherThreadCount: 0,
  recentArtifactName: null,
  inLocalProject: false,
  openTaskCount: 0,
};

const ids = (ctx: PresetContext) => pickPresets(ctx).map((preset) => preset.id);

describe("pickPresets", () => {
  it("什么数据都没有时只出四条无条件的", () => {
    expect(ids(idle)).toEqual(["newPpt", "startProject", "morningReminder", "weeklyReport"]);
  });

  it("条件都满足时 8 条按方案 §5 的顺序全出", () => {
    const busy: PresetContext = {
      otherThreadCount: 3,
      recentArtifactName: "方案.md",
      inLocalProject: true,
      openTaskCount: 3,
    };

    expect(ids(busy)).toEqual(EXAMPLE_PRESETS.map((preset) => preset.id));
  });

  it("历史对话、未结束任务不到 3 个时不出对应的两条", () => {
    const ctx = { ...idle, otherThreadCount: 2, openTaskCount: 2 };

    expect(ids(ctx)).not.toContain("recentWork");
    expect(ids(ctx)).not.toContain("prioritize");
  });
});

describe("预置的显示条件数据", () => {
  it("历史对话数不算当前这个", () => {
    const threads = [{ id: "a" }, { id: "b" }, { id: "c" }] as Thread[];

    expect(countOtherThreads(threads, "b")).toBe(2);
    expect(countOtherThreads(threads, null)).toBe(3);
  });

  it("只有 ended 算结束的任务", () => {
    const issues = [{ status: "ended" }, { status: "running" }, { status: "queued" }];

    expect(countOpenIssues(issues as IssueRecord[])).toBe(2);
  });

  it("取最近 3 天里最新的产出文件名（created_at 是秒）", () => {
    const items = [
      { file_name: "旧.md", created_at: nowS - 4 * DAY_S },
      { file_name: "较新.md", created_at: nowS - DAY_S },
      { file_name: "最新.pptx", created_at: nowS - 60 },
    ] as AgentOutputRow[];

    expect(recentArtifactName(items, NOW_MS)).toBe("最新.pptx");
    expect(recentArtifactName(items.slice(0, 1), NOW_MS)).toBeNull();
    expect(recentArtifactName([], NOW_MS)).toBeNull();
  });
});
