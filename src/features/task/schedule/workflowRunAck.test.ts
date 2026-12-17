/**
 * 逐条看过：水位只在前面连着都看过时才往后推，单记不越攒越多；store 与两个动作按这个规则写，
 * 「知道了」只让本条消失，「打开运行记录」另投跨页请求。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { iso, makeRun, makeTask, ms } from "./__fixtures__/workflowFixtures";
import { ackWorkflowItem, openWorkflowItem } from "./workflowCenterActions";
import { buildWorkflowCenterItems } from "./workflowCenterItems";
import { applyRunAck } from "./workflowRunAck";
import { useWorkflowRunsRequestStore } from "./workflowRunsRequest";
import { useWorkflowScheduleSeenStore } from "./workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "./workflowScheduleStore";

const SEEN = 1_000;
const fresh = [
  { runId: "r1", finishedAtMs: 1_100 },
  { runId: "r2", finishedAtMs: 1_200 },
  { runId: "r3", finishedAtMs: 1_300 },
];

describe("applyRunAck", () => {
  it("看过最早的一次：水位推到它，不留单记", () => {
    const next = applyRunAck({ seenAt: SEEN, acked: [] }, fresh, ["r1"]);
    expect(next).toEqual({ seenAt: 1_100, acked: [] });
  });

  it("看过中间一次：水位不动，记单记；再看过最早的一次，水位连着推过两次", () => {
    const middle = applyRunAck({ seenAt: SEEN, acked: [] }, fresh, ["r2"]);
    expect(middle).toEqual({ seenAt: SEEN, acked: ["r2"] });
    expect(applyRunAck(middle, fresh, ["r1"])).toEqual({ seenAt: 1_200, acked: [] });
  });

  it("全看过：水位推到最近一次", () => {
    expect(applyRunAck({ seenAt: SEEN, acked: [] }, fresh, ["r1", "r2", "r3"])).toEqual({
      seenAt: 1_300,
      acked: [],
    });
  });

  it("结束时间相同的几次要都看过才一起越过", () => {
    const tie = [
      { runId: "a", finishedAtMs: 1_100 },
      { runId: "b", finishedAtMs: 1_100 },
    ];
    const next = applyRunAck({ seenAt: SEEN, acked: [] }, tie, ["a"]);
    expect(next).toEqual({ seenAt: SEEN, acked: ["a"] });
  });

  it("不在新运行里的旧单记丢掉；还没同步过水位的不记", () => {
    expect(applyRunAck({ seenAt: SEEN, acked: ["gone"] }, fresh, ["r3"])).toEqual({
      seenAt: SEEN,
      acked: ["r3"],
    });
    const unsynced = { seenAt: undefined, acked: [] };
    expect(applyRunAck(unsynced, fresh, ["r1"])).toBe(unsynced);
  });
});

describe("工作流条目的动作", () => {
  const seenAt = ms(11, 11, 8, 0);
  const runs = [
    makeRun("ok", "a", { startedAt: iso(11, 11, 10, 0), finishedAt: iso(11, 11, 10, 1) }),
    makeRun("bad", "a", { status: "failed" }),
  ];

  function items() {
    const seen = useWorkflowScheduleSeenStore.getState();
    const { tasks, runsByTask, runDetails } = useWorkflowScheduleStore.getState();
    return buildWorkflowCenterItems({ tasks, runsByTask, runDetails, ...seen });
  }

  function itemById(id: string) {
    const item = items().find((entry) => entry.id === id);
    if (!item) throw new Error(`没有条目 ${id}`);
    return item;
  }

  beforeEach(() => {
    useWorkflowScheduleStore.setState({
      tasks: [makeTask("a")],
      runsByTask: { a: runs },
      runDetails: {},
    });
    useWorkflowScheduleSeenStore.setState({ seenAt: { a: seenAt }, ackedRuns: {} });
    useWorkflowRunsRequestStore.setState({ seq: 0, pending: null });
  });

  it("知道了较新的 day 条：只它消失，更早的失败还在；不投跨页请求", () => {
    ackWorkflowItem(itemById("day:a:2026-11-11"));
    expect(items().map((item) => item.id)).toEqual(["run:bad"]);
    expect(useWorkflowScheduleSeenStore.getState()).toMatchObject({
      seenAt: { a: seenAt },
      ackedRuns: { a: ["ok"] },
    });
    expect(useWorkflowRunsRequestStore.getState().pending).toBeNull();
  });

  it("再知道了失败那条：水位推过两次，单记清空", () => {
    ackWorkflowItem(itemById("day:a:2026-11-11"));
    ackWorkflowItem(itemById("run:bad"));
    expect(items()).toEqual([]);
    expect(useWorkflowScheduleSeenStore.getState()).toMatchObject({
      seenAt: { a: ms(11, 11, 10, 1) },
      ackedRuns: {},
    });
  });

  it("打开运行记录：记为看过，并请求打开这个任务、展开这一条最近的一次", () => {
    openWorkflowItem(itemById("run:bad"));
    expect(useWorkflowScheduleSeenStore.getState().seenAt.a).toBe(ms(11, 11, 9, 2));
    expect(useWorkflowRunsRequestStore.getState().take()).toEqual({ taskId: "a", runId: "bad" });
  });

  it("同步时任务不再定时：单记一并删掉", () => {
    useWorkflowScheduleSeenStore.setState({ ackedRuns: { a: ["ok"], gone: ["x"] } });
    useWorkflowScheduleSeenStore.getState().reconcile(["a"], ms(11, 11, 12, 0));
    expect(useWorkflowScheduleSeenStore.getState().ackedRuns).toEqual({ a: ["ok"] });
  });
});
