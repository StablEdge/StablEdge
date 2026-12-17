import { describe, expect, it } from "vitest";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import {
  NAV_ROW_KIND,
  buildNavRows,
  findSourceRuns,
  isSourcedQuestion,
  runContaining,
} from "./navRows";
import { NAV_GROUP_TONE, NAV_SOURCE_GROUP_MIN } from "./navVirtualConstants";

const plain = (id: string): UserQuestionAnchor => ({ turnId: id, content: id });
const peer = (id: string): UserQuestionAnchor => ({ turnId: id, content: id, source: "peer" });
const sub = (id: string): UserQuestionAnchor => ({ turnId: id, content: id, source: "subagent" });
const other = (id: string): UserQuestionAnchor => ({ turnId: id, content: id, source: "system" });
const scheduled = (id: string): UserQuestionAnchor => ({
  turnId: id,
  content: id,
  source: "scheduled_task",
});
const answered = (id: string): UserQuestionAnchor => ({
  turnId: id,
  content: id,
  source: "question_answer",
});
const userSource = (id: string): UserQuestionAnchor => ({
  turnId: id,
  content: id,
  source: "user",
});

const noSwitch = () => false;

describe("findSourceRuns", () => {
  it(`连续 ≥${NAV_SOURCE_GROUP_MIN} 条来源行成组，单条不成组，按种类定组的语气`, () => {
    const questions = [
      plain("a"),
      peer("p1"),
      peer("p2"),
      plain("b"),
      sub("s1"),
      sub("s2"),
      sub("s3"),
      plain("c"),
      peer("m1"),
      sub("m2"),
      plain("d"),
      peer("single"),
    ];
    expect(findSourceRuns(questions, noSwitch)).toEqual([
      { first: 1, last: 2, id: "p1", tone: NAV_GROUP_TONE.PEER },
      { first: 4, last: 6, id: "s1", tone: NAV_GROUP_TONE.SUBAGENT },
      { first: 8, last: 9, id: "m1", tone: NAV_GROUP_TONE.MIXED },
    ]);
  });

  it("旧字段 fromPeer 也算来信；其它系统轮也画来源行，连着的合进「外来消息」", () => {
    const questions = [
      { turnId: "f1", content: "x", fromPeer: true },
      peer("p"),
      plain("a"),
      other("o1"),
      other("o2"),
    ];
    expect(findSourceRuns(questions, noSwitch)).toEqual([
      { first: 0, last: 1, id: "f1", tone: NAV_GROUP_TONE.PEER },
      { first: 3, last: 4, id: "o1", tone: NAV_GROUP_TONE.MIXED },
    ]);
    expect(isSourcedQuestion(other("o"))).toBe(true);
    expect(isSourcedQuestion(answered("q"))).toBe(true);
    expect(isSourcedQuestion(userSource("u"))).toBe(false);
    expect(isSourcedQuestion(plain("u"))).toBe(false);
  });

  it("全是定时的组叫「定时 ×N」，定时与来信 / 问题已回答混着的叫「外来消息」", () => {
    const questions = [
      scheduled("t1"),
      scheduled("t2"),
      scheduled("t3"),
      plain("a"),
      scheduled("t4"),
      peer("p1"),
      plain("b"),
      answered("q1"),
      scheduled("t5"),
      plain("c"),
      sub("s1"),
      answered("q2"),
    ];
    expect(findSourceRuns(questions, noSwitch)).toEqual([
      { first: 0, last: 2, id: "t1", tone: NAV_GROUP_TONE.SCHEDULE },
      { first: 4, last: 5, id: "t4", tone: NAV_GROUP_TONE.MIXED },
      { first: 7, last: 8, id: "q1", tone: NAV_GROUP_TONE.MIXED },
      { first: 10, last: 11, id: "s1", tone: NAV_GROUP_TONE.MIXED },
    ]);
  });

  it("组中间某条上方有模型切换分隔行时在那里断开，分隔行不被收进组", () => {
    const questions = [peer("p0"), peer("p1"), peer("p2"), peer("p3"), peer("p4")];
    const runs = findSourceRuns(questions, (idx) => idx === 2 || idx === 4);
    expect(runs.map(({ first, last }) => [first, last])).toEqual([
      [0, 1],
      [2, 3],
    ]);
  });

  it("末尾的连续来源行也成组；runContaining 按序号找组", () => {
    const questions = [plain("a"), peer("p1"), peer("p2"), peer("p3")];
    const runs = findSourceRuns(questions, noSwitch);
    expect(runs).toHaveLength(1);
    expect(runContaining(runs, 0)).toBeNull();
    expect(runContaining(runs, 2)?.id).toBe("p1");
    expect(runContaining(runs, 3)?.id).toBe("p1");
    expect(runContaining([], 0)).toBeNull();
  });
});

describe("buildNavRows", () => {
  const questions = [plain("a"), peer("p1"), peer("p2"), peer("p3"), plain("b")];
  const hasSwitch = (idx: number) => idx === 1 || idx === 4;
  const runs = findSourceRuns(questions, hasSwitch);

  it("收起的组只留组行，分隔行仍在组行上方", () => {
    const rows = buildNavRows(questions, hasSwitch, runs, () => false);
    expect(rows.map((row) => `${row.kind}:${row.idx}`)).toEqual([
      `${NAV_ROW_KIND.QUESTION}:0`,
      `${NAV_ROW_KIND.SWITCH}:1`,
      `${NAV_ROW_KIND.GROUP}:1`,
      `${NAV_ROW_KIND.SWITCH}:4`,
      `${NAV_ROW_KIND.QUESTION}:4`,
    ]);
    const group = rows[2];
    expect(group.kind === NAV_ROW_KIND.GROUP && group.expanded).toBe(false);
  });

  it("展开的组：组行之后照常列出组内各行；key 互不重复", () => {
    const rows = buildNavRows(questions, hasSwitch, runs, () => true);
    expect(rows.map((row) => `${row.kind}:${row.idx}`)).toEqual([
      `${NAV_ROW_KIND.QUESTION}:0`,
      `${NAV_ROW_KIND.SWITCH}:1`,
      `${NAV_ROW_KIND.GROUP}:1`,
      `${NAV_ROW_KIND.SOURCE}:1`,
      `${NAV_ROW_KIND.SOURCE}:2`,
      `${NAV_ROW_KIND.SOURCE}:3`,
      `${NAV_ROW_KIND.SWITCH}:4`,
      `${NAV_ROW_KIND.QUESTION}:4`,
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });
});
