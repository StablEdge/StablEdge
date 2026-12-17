/**
 * 「算哪些运行」的规则：只认已结束的定时运行、失败含超时、结束时刻的退路、最近一次的结束时间；
 * 以及看过时间的合并与同步。
 */
import { describe, expect, it } from "vitest";
import { iso, makeRun, ms } from "./__fixtures__/workflowFixtures";
import {
  finishedAtOf,
  isFailedRunStatus,
  isFinishedScheduledRun,
  lastScheduledFinishedAt,
} from "./workflowScheduleCards";
import { mergeSeen, reconcileSeen } from "./workflowScheduleSeenStore";

const BEFORE_RUN = ms(11, 11, 8, 0);
const AFTER_RUN = ms(11, 11, 10, 0);

describe("运行规则", () => {
  it("只认已结束的定时运行：手动 / 测试、取消、跳过、排队、运行中都不算", () => {
    expect(isFinishedScheduledRun(makeRun("ok", "a"))).toBe(true);
    expect(isFinishedScheduledRun(makeRun("late", "a", { status: "timeout" }))).toBe(true);
    expect(isFinishedScheduledRun(makeRun("m", "a", { trigger: "manual" }))).toBe(false);
    for (const status of ["cancelled", "skipped", "queued", "running"] as const) {
      expect(isFinishedScheduledRun(makeRun(status, "a", { status }))).toBe(false);
    }
  });

  it("失败和超时都按失败", () => {
    expect(isFailedRunStatus("failed")).toBe(true);
    expect(isFailedRunStatus("timeout")).toBe(true);
    expect(isFailedRunStatus("succeeded")).toBe(false);
  });

  it("结束时刻：有结束时间用它，没有就用开始时间", () => {
    expect(finishedAtOf(makeRun("ok", "a"))).toBe(ms(11, 11, 9, 2));
    const open = makeRun("x", "a", { finishedAt: null });
    expect(finishedAtOf(open)).toBe(ms(11, 11, 9, 0));
    expect(finishedAtOf(null)).toBeNull();
  });

  it("lastScheduledFinishedAt 只看已结束的定时运行，取开始最晚的那次", () => {
    expect(lastScheduledFinishedAt([makeRun("m", "a", { trigger: "manual" })])).toBeNull();
    const runs = [
      makeRun("s", "a"),
      makeRun("live", "a", { status: "running", startedAt: iso(11, 11, 18, 0), finishedAt: null }),
      makeRun("newer", "a", { startedAt: iso(11, 11, 12, 0), finishedAt: iso(11, 11, 12, 5) }),
    ];
    expect(lastScheduledFinishedAt(runs)).toBe(ms(11, 11, 12, 5));
  });
});

describe("看过时间", () => {
  it("只往后挪：旧的结束时间不会把条目变回新", () => {
    const current = { a: AFTER_RUN };
    expect(mergeSeen(current, { a: BEFORE_RUN })).toBe(current);
    expect(mergeSeen(current, { a: AFTER_RUN + 1, b: 5 })).toEqual({ a: AFTER_RUN + 1, b: 5 });
  });

  it("同步：没见过的记为现在，不再定时的移除，没变化时返回原对象", () => {
    const current = { a: 1, gone: 2 };
    expect(reconcileSeen(current, ["a", "b"], 99)).toEqual({ a: 1, b: 99 });
    const same = { a: 1 };
    expect(reconcileSeen(same, ["a"], 99)).toBe(same);
  });
});
