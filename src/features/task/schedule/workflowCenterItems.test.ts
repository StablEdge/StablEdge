/**
 * 消息中心工作流条目：失败的一次一条、成功的按工作流 · 某天合一行、只认新的定时运行、
 * 单独看过的不再列、详情三态、用时兜底，以及「内容相同」的判断。
 */
import { describe, expect, it } from "vitest";
import type { TaskRunIndexEntry } from "../types";
import { iso, makeRun, makeTask, ms } from "./__fixtures__/workflowFixtures";
import {
  buildWorkflowCenterItems,
  freshRunFinishes,
  sameWorkflowItems,
  WORKFLOW_ITEM_KIND,
  workflowItemRuns,
  type WorkflowCenterInput,
} from "./workflowCenterItems";

const SEEN_BEFORE = ms(11, 11, 8, 0);
const DETAIL = { failure: null, result: "日报已发到项目群" };

function at(day: number, hour: number, minute: number): Partial<TaskRunIndexEntry> {
  return { startedAt: iso(11, day, hour, minute), finishedAt: iso(11, day, hour, minute + 1) };
}

function input(
  runsByTask: Record<string, TaskRunIndexEntry[]>,
  patch: Partial<WorkflowCenterInput> = {},
): WorkflowCenterInput {
  const ids = Object.keys(runsByTask);
  return {
    tasks: ids.map((id) => makeTask(id)),
    runsByTask,
    seenAt: Object.fromEntries(ids.map((id) => [id, SEEN_BEFORE])),
    ackedRuns: {},
    runDetails: {},
    ...patch,
  };
}

describe("buildWorkflowCenterItems", () => {
  it("失败 / 超时一次一条；成功的同一天合一行，新到旧；手动、取消、跳过不算", () => {
    const items = buildWorkflowCenterItems(
      input({
        a: [
          makeRun("ok2", "a", at(11, 10, 0)),
          makeRun("bad", "a", { ...at(11, 9, 30), status: "failed" }),
          makeRun("ok1", "a", at(11, 9, 0)),
          makeRun("late", "a", { ...at(11, 8, 30), status: "timeout" }),
          makeRun("manual", "a", { ...at(11, 11, 0), trigger: "manual" }),
          makeRun("skip", "a", { ...at(11, 11, 30), status: "skipped" }),
        ],
      }),
    );
    expect(items.map((item) => [item.kind, item.id])).toEqual([
      [WORKFLOW_ITEM_KIND.DAY, "day:a:2026-11-11"],
      [WORKFLOW_ITEM_KIND.RUN, "run:bad"],
      [WORKFLOW_ITEM_KIND.RUN, "run:late"],
    ]);
    const [day] = items;
    if (day.kind !== WORKFLOW_ITEM_KIND.DAY) throw new Error("应当是 day 条");
    expect(day.runs.map((run) => run.runId)).toEqual(["ok2", "ok1"]);
    expect(day.timeMs).toBe(ms(11, 11, 10, 1));
    expect(day.title).toBe("任务 a");
  });

  it("不同天分开；看过时间之前的、单独看过的、没同步过看过时间的都不列", () => {
    const items = buildWorkflowCenterItems(
      input(
        {
          a: [
            makeRun("d12", "a", at(12, 9, 0)),
            makeRun("d11", "a", at(11, 9, 0)),
            makeRun("acked", "a", at(11, 9, 30)),
            makeRun("old", "a", at(11, 7, 0)),
          ],
          fresh: [makeRun("f1", "fresh", at(11, 8, 30))],
        },
        { ackedRuns: { a: ["acked"] } },
      ),
    );
    const ids = items.map((item) => item.id);
    expect(ids).toEqual(["day:a:2026-11-12", "day:a:2026-11-11", "day:fresh:2026-11-11"]);
    const unsynced = input({ a: [makeRun("x", "a")] }, { seenAt: {} });
    expect(buildWorkflowCenterItems(unsynced)).toEqual([]);
  });

  it("没设定时的任务不列", () => {
    const data = input({ a: [makeRun("x", "a")] });
    const items = buildWorkflowCenterItems({ ...data, tasks: [makeTask("a", { schedule: null })] });
    expect(items).toEqual([]);
  });

  it("运行字段：详情三态、失败含超时、用时没有就按开始到结束算", () => {
    const items = buildWorkflowCenterItems(
      input(
        {
          a: [makeRun("a1", "a", { status: "timeout" })],
          b: [makeRun("b1", "b", { status: "failed" })],
          c: [makeRun("c1", "c", { durationMs: null })],
        },
        { runDetails: { b1: null, c1: DETAIL } },
      ),
    );
    const runs = Object.fromEntries(items.map((item) => [item.taskId, workflowItemRuns(item)[0]]));
    expect(runs.a).toMatchObject({ failed: true, detail: undefined, durationMs: 124_000 });
    expect(runs.b).toMatchObject({ failed: true, detail: null });
    expect(runs.c).toMatchObject({ failed: false, detail: DETAIL, durationMs: 120_000 });
  });
});

describe("freshRunFinishes", () => {
  it("给单记时跳过；不给时含已单独看过的（算水位用）", () => {
    const runs = [makeRun("r2", "a", at(11, 10, 0)), makeRun("r1", "a", at(11, 9, 0))];
    expect(freshRunFinishes(runs, SEEN_BEFORE, ["r2"]).map((run) => run.runId)).toEqual(["r1"]);
    expect(freshRunFinishes(runs, SEEN_BEFORE, undefined)).toEqual([
      { runId: "r2", finishedAtMs: ms(11, 11, 10, 1) },
      { runId: "r1", finishedAtMs: ms(11, 11, 9, 1) },
    ]);
  });
});

describe("sameWorkflowItems", () => {
  it("内容相同就相同；详情读回来、多一次运行都算变了，但 id 都不变", () => {
    const data = input({ a: [makeRun("a1", "a")], b: [makeRun("b1", "b", { status: "failed" })] });
    const first = buildWorkflowCenterItems(data);
    expect(sameWorkflowItems(first, buildWorkflowCenterItems(data))).toBe(true);
    const loaded = buildWorkflowCenterItems({ ...data, runDetails: { a1: DETAIL } });
    expect(sameWorkflowItems(first, loaded)).toBe(false);
    const a = [makeRun("a2", "a", at(11, 10, 0)), makeRun("a1", "a")];
    const more = buildWorkflowCenterItems({ ...data, runsByTask: { ...data.runsByTask, a } });
    expect(sameWorkflowItems(first, more)).toBe(false);
    const idsOf = (items: readonly { id: string }[]) => items.map((item) => item.id).sort();
    expect(idsOf(loaded)).toEqual(idsOf(first));
    expect(idsOf(more)).toEqual(idsOf(first));
  });
});
