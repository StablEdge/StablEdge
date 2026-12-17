import { describe, expect, it } from "vitest";
import type { AgentOutputRow } from "../../generated/commands";
import {
  artifactDateGroupBoundaries,
  artifactDateGroupKey,
  groupArtifactsByDate,
} from "./dateGroups";

function seconds(year: number, month: number, day: number): number {
  return new Date(year, month - 1, day, 12).getTime() / 1000;
}

function row(id: string, createdAt: number): AgentOutputRow {
  return {
    id,
    idempotency_key: id,
    workspace_uuid: null,
    thread_id: "thread",
    turn_id: "turn",
    stream_id: null,
    tool_call_id: id,
    file_name: `${id}.md`,
    stored_path: `C:/${id}.md`,
    file_size: 1,
    mime_type: "text/markdown",
    title: id,
    description: "",
    source: "generated",
    primary: true,
    created_at: createdAt,
  };
}

describe("artifact date groups", () => {
  const now = new Date(2026, 6, 24, 16);

  it("uses non-overlapping local calendar boundaries", () => {
    expect(artifactDateGroupKey(seconds(2026, 7, 24), now)).toBe("today");
    expect(artifactDateGroupKey(seconds(2026, 7, 23), now)).toBe("threeDays");
    expect(artifactDateGroupKey(seconds(2026, 7, 21), now)).toBe("threeDays");
    expect(artifactDateGroupKey(seconds(2026, 7, 20), now)).toBe("thisWeek");
    expect(artifactDateGroupKey(seconds(2026, 7, 1), now)).toBe("thisMonth");
    expect(artifactDateGroupKey(seconds(2026, 6, 30), now)).toBe("earlier");
  });

  it("keeps the requested display order and omits empty groups", () => {
    const groups = groupArtifactsByDate(
      [
        row("month", seconds(2026, 7, 1)),
        row("today", seconds(2026, 7, 24)),
        row("earlier", seconds(2026, 6, 30)),
      ],
      now,
    );

    expect(groups.map((group) => group.key)).toEqual(["today", "thisMonth", "earlier"]);
    expect(groups.map((group) => group.count)).toEqual([1, 1, 1]);
  });

  it("uses host group counts for headings, never below the loaded rows", () => {
    const groups = groupArtifactsByDate(
      [
        row("today", seconds(2026, 7, 24)),
        row("a", seconds(2026, 7, 1)),
        row("b", seconds(2026, 7, 2)),
      ],
      now,
      [9, 0, 0, 1, 4],
    );

    expect(groups.map((group) => [group.key, group.count])).toEqual([
      ["today", 9],
      ["thisMonth", 2],
    ]);
  });

  it("boundaries are non-increasing and classify the same way as the group keys", () => {
    const boundaries = artifactDateGroupBoundaries(now);
    expect(boundaries).toHaveLength(4);
    expect([...boundaries].sort((a, b) => b - a)).toEqual(boundaries);
    const keys = ["today", "threeDays", "thisWeek", "thisMonth", "earlier"];
    for (const day of [24, 23, 21, 20, 1]) {
      const at = seconds(2026, 7, day);
      const index = boundaries.findIndex((boundary) => at >= boundary);
      expect(keys[index === -1 ? boundaries.length : index]).toBe(artifactDateGroupKey(at, now));
    }
    // 早于本月的落在最后一组。
    expect(boundaries.every((boundary) => seconds(2026, 6, 30) < boundary)).toBe(true);
  });

  it("collapses a week start that is later than the three-day boundary", () => {
    // 2026-07-22 是周三：本周一 07-20 晚于「近三天」下界 07-19，本周组为空。
    const wednesday = new Date(2026, 6, 22, 9);
    const [, threeDays, week] = artifactDateGroupBoundaries(wednesday);
    expect(week).toBe(threeDays);
  });
});
