import { describe, expect, it } from "vitest";
import { QUESTION_FILTER } from "./constants";
import { countWithMirrors, groupByMasterTurn, matchesFilterWithMirrors } from "./timelineModel";
import { makeMirror, makeQuestion } from "./questionTestFixtures";

const ids = (groups: ReturnType<typeof groupByMasterTurn>) =>
  groups.map((group) => [group.turn, group.items.map((item) => item.id)]);

describe("groupByMasterTurn", () => {
  it("主对话来源按 source_turn_no，从对话来源按创建时间归入相邻组；最新组在上、组内升序", () => {
    const groups = groupByMasterTurn(
      [
        makeQuestion({ id: "m3b", source_turn_no: 3, created_at_ms: 320 }),
        makeQuestion({ id: "m2", source_turn_no: 2, created_at_ms: 200 }),
        makeMirror({ id: "c3", source_turn_no: 3, created_at_ms: 300 }),
        makeQuestion({
          id: "s1",
          source_kind: "slave_agent",
          source_thread_id: "a",
          source_turn_no: 9,
          created_at_ms: 250,
        }),
        makeQuestion({ id: "s2", source_thread_id: "a", source_turn_no: null, created_at_ms: 400 }),
      ],
      "m",
    );
    expect(ids(groups)).toEqual([
      [3, ["c3", "m3b", "s2"]],
      [2, ["m2", "s1"]],
    ]);
  });

  it("比所有组都早的归最早一组；source_turn_no 为空的老数据按时间归组", () => {
    const groups = groupByMasterTurn(
      [
        makeQuestion({ id: "m5", source_turn_no: 5, created_at_ms: 500 }),
        makeQuestion({ id: "m4", source_turn_no: 4, created_at_ms: 400 }),
        makeQuestion({ id: "early", source_thread_id: "a", created_at_ms: 10 }),
        makeQuestion({ id: "legacy", source_turn_no: null, created_at_ms: 450 }),
      ],
      "m",
    );
    expect(ids(groups)).toEqual([
      [5, ["m5"]],
      [4, ["early", "m4", "legacy"]],
    ]);
  });

  it("整张表都没有轮次时只有一组；空表没有组", () => {
    const groups = groupByMasterTurn(
      [
        makeQuestion({ id: "b", source_turn_no: null, created_at_ms: 2 }),
        makeQuestion({ id: "a", source_turn_no: null, created_at_ms: 1 }),
      ],
      "m",
    );
    expect(ids(groups)).toEqual([[null, ["a", "b"]]]);
    expect(groupByMasterTurn([], "m")).toEqual([]);
  });
});

describe("带镜像的筛选与计数", () => {
  const rows = [
    makeQuestion({ id: "p" }),
    makeQuestion({ id: "d", status: "delivered" }),
    makeMirror({ id: "mp" }),
    makeMirror({ id: "md", status: "delivered", answer_option: "approved" }),
    makeMirror({ id: "mv", status: "void", void_by: "system", void_reason: "card_timeout" }),
  ];

  it("待处理的镜像在「待回答」里，已结束的镜像只在「全部」里", () => {
    const pick = (filter: (typeof QUESTION_FILTER)[keyof typeof QUESTION_FILTER]) =>
      rows.filter((row) => matchesFilterWithMirrors(row, filter)).map((row) => row.id);
    expect(pick(QUESTION_FILTER.PENDING)).toEqual(["p", "mp"]);
    expect(pick(QUESTION_FILTER.DELIVERED)).toEqual(["d"]);
    expect(pick(QUESTION_FILTER.VOID)).toEqual([]);
    expect(pick(QUESTION_FILTER.ALL)).toEqual(["p", "d", "mp", "md", "mv"]);
  });

  it("计数与筛选同口径", () => {
    expect(countWithMirrors(rows)).toEqual({
      pending: 2,
      answered: 0,
      delivered: 1,
      void: 0,
      failed: 0,
      all: 5,
    });
  });
});
