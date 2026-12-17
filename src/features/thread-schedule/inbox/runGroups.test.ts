import { describe, expect, it } from "vitest";
import type { ThreadScheduleRunDto } from "../../../generated/commands";
import { RUN_GROUP, RUN_VIEW } from "./listLayout";
import { groupRunsByDay, startOfLocalDay, visibleRuns } from "./runGroups";

const NOW = new Date(2026, 0, 5, 15, 30).getTime();
const TODAY_9AM = new Date(2026, 0, 5, 9, 0).getTime();
const YESTERDAY = new Date(2026, 0, 4, 23, 59).getTime();

function run(id: string, dueAt: number, unread = false): ThreadScheduleRunDto {
  return { id, due_at: dueAt, unread } as ThreadScheduleRunDto;
}

const ids = (list: readonly ThreadScheduleRunDto[]) => list.map((r) => r.id);

describe("runGroups", () => {
  it("当天零点按本地时区算", () => {
    expect(startOfLocalDay(NOW)).toBe(new Date(2026, 0, 5).getTime());
  });

  it("按到点那天分今天 / 更早，空组不出", () => {
    const sections = groupRunsByDay([run("a", TODAY_9AM), run("b", YESTERDAY)], NOW);
    expect(sections.map((s) => s.key)).toEqual([RUN_GROUP.TODAY, RUN_GROUP.EARLIER]);
    expect(ids(sections[1].runs)).toEqual(["b"]);
    expect(groupRunsByDay([run("b", YESTERDAY)], NOW).map((s) => s.key)).toEqual([
      RUN_GROUP.EARLIER,
    ]);
  });

  it("未读视图合并第一页之外取齐的未读，去重并按到点时间倒序", () => {
    const runs = [run("a", TODAY_9AM, true), run("b", YESTERDAY, false)];
    const extra = [run("a", TODAY_9AM, true), run("c", YESTERDAY - 1, true)];
    expect(ids(visibleRuns(RUN_VIEW.UNREAD, runs, extra))).toEqual(["a", "c"]);
    expect(ids(visibleRuns(RUN_VIEW.ALL, runs, extra))).toEqual(["a", "b"]);
  });
});
