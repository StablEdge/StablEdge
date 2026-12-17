import { describe, expect, it } from "vitest";
import type { TeamTask } from "../../generated/commands";
import { splitRounds, type OfficeRound } from "./officeTasks";

function task(id: string, createdAt: number): TeamTask {
  return {
    id,
    threadId: "office-1",
    memberId: "writer",
    title: id,
    detail: "",
    status: "accepted",
    ticked: false,
    result: "",
    files: [],
    rejectReason: "",
    progress: [],
    attempt: 1,
    workerId: "w1",
    createdAt,
    updatedAt: createdAt,
  };
}

const rounds = (...items: Array<[string, number, string]>): OfficeRound[] =>
  items.map(([id, at, title]) => ({ id, at, title }));

describe("splitRounds", () => {
  it("没有轮次时全部算本轮", () => {
    const tasks = [task("a", 1), task("b", 2)];
    expect(splitRounds(tasks, [])).toEqual({ current: tasks, history: [] });
  });

  it("最近一轮是本轮，更早有卡片的轮进历史（新的在前）", () => {
    const tasks = [task("old", 100), task("mid", 200), task("now", 300)];
    const result = splitRounds(
      tasks,
      rounds(["r1", 50, "第一问"], ["r2", 150, "第二问"], ["r3", 250, "第三问"]),
    );
    expect(result.current.map((item) => item.id)).toEqual(["now"]);
    expect(
      result.history.map(({ round, tasks: own }) => [round.id, own.map((item) => item.id)]),
    ).toEqual([
      ["r2", ["mid"]],
      ["r1", ["old"]],
    ]);
  });

  it("空轮不进历史；只有一轮时本轮收下全部卡片", () => {
    expect(
      splitRounds([task("a", 250)], rounds(["r1", 50, "一"], ["r2", 200, "二"])).history,
    ).toEqual([]);
    expect(
      splitRounds([task("early", 10), task("late", 90)], rounds(["r1", 50, "唯一"])).current.map(
        (item) => item.id,
      ),
    ).toEqual(["early", "late"]);
  });
});
