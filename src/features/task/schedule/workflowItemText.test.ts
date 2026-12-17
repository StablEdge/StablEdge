/**
 * 工作流条目文案：失败写卡在哪一步（节点名走节点类型文案）、成功写「用时 · 结果一句」、
 * 多次成功写「成功 N 次」、详情没读到时的退路、用时的几档写法、标签只给失败。
 */
import { describe, expect, it } from "vitest";
import { TASK_NODE_LABEL_KEYS } from "../constants";
import {
  workflowCenterRun,
  workflowDayItem,
  workflowRunItem,
} from "./__fixtures__/workflowCenterFixtures";
import { WORKFLOW_CENTER_I18N_PREFIX, WORKFLOW_FAILED_TONE } from "./constants";
import { durationLabel, workflowItemText, workflowRunText } from "./workflowItemText";

const W = WORKFLOW_CENTER_I18N_PREFIX;

/** 返回「键」或「键 + 参数 JSON」，断言里看得出用了哪条文案、填了什么。 */
function t(key: string, params?: Record<string, unknown>): string {
  return params ? `${key} ${JSON.stringify(params)}` : key;
}

describe("durationLabel", () => {
  it("不到一分钟写秒（至少 1 秒）；不到一小时写分秒，整分不带秒；再长写时分", () => {
    expect(durationLabel(t, 200)).toBe(t(`${W}.duration.seconds`, { s: 1 }));
    expect(durationLabel(t, 45_000)).toBe(t(`${W}.duration.seconds`, { s: 45 }));
    expect(durationLabel(t, 124_000)).toBe(t(`${W}.duration.minutesSeconds`, { m: 2, s: 4 }));
    expect(durationLabel(t, 180_000)).toBe(t(`${W}.duration.minutes`, { m: 3 }));
    expect(durationLabel(t, 3_900_000)).toBe(t(`${W}.duration.hoursMinutes`, { h: 1, m: 5 }));
  });
});

describe("workflowRunText", () => {
  const duration = t(`${W}.duration.minutesSeconds`, { m: 2, s: 4 });

  it("成功且有结果一句：结果写那一句，摘要「用时 · 结果」", () => {
    const text = workflowRunText(
      workflowCenterRun({ detail: { failure: null, result: "已发" } }),
      t,
    );
    expect(text.outcome).toBe("已发");
    expect(text.duration).toBe(duration);
    expect(text.summary).toBe(t(`${W}.summary.tookWithResult`, { duration, result: "已发" }));
  });

  it("成功但详情没读到：结果写状态，摘要只写用时；没有用时摘要退回结果", () => {
    const text = workflowRunText(workflowCenterRun(), t);
    expect(text.outcome).toBe("status.succeeded");
    expect(text.summary).toBe(t(`${W}.summary.took`, { duration }));
    const noDuration = workflowRunText(workflowCenterRun({ durationMs: null }), t);
    expect(noDuration.duration).toBeNull();
    expect(noDuration.summary).toBe("status.succeeded");
  });

  it("失败：结果与摘要都写卡在哪一步，节点名用节点类型文案", () => {
    const [nodeType, labelKey] = Object.entries(TASK_NODE_LABEL_KEYS)[0];
    const failure = { step: 2, nodeType, error: "超时了" };
    const detail = { failure, result: null };
    const run = workflowCenterRun({ status: "failed", failed: true, detail });
    const params = { step: 2, node: labelKey, error: "超时了" };
    const expected = t(`${W}.summary.failedAtWithError`, params);
    expect(workflowRunText(run, t)).toMatchObject({ outcome: expected, summary: expected });
  });

  it("失败但没有错误摘要、节点类型没登记：不带错误，节点名原样；详情读失败写状态", () => {
    const failure = { step: 1, nodeType: "custom_x", error: "" };
    const detail = { failure, result: null };
    const run = workflowCenterRun({ status: "timeout", failed: true, detail });
    const expected = t(`${W}.summary.failedAt`, { step: 1, node: "custom_x" });
    expect(workflowRunText(run, t).outcome).toBe(expected);
    const unread = workflowCenterRun({ status: "failed", failed: true, detail: null });
    expect(workflowRunText(unread, t).summary).toBe("status.failed");
  });
});

describe("workflowItemText", () => {
  it("run 条：来源「工作流」，红色状态标签", () => {
    const text = workflowItemText(workflowRunItem(), t);
    expect(text).toMatchObject({ title: "日报", source: `${W}.source`, summary: "status.failed" });
    expect(text.tag).toEqual({ tone: WORKFLOW_FAILED_TONE, label: "status.failed" });
  });

  it("day 条：一次时同那次的摘要，多次写「成功 N 次」，都没有标签", () => {
    const one = workflowItemText(workflowDayItem(), t);
    expect(one.summary.startsWith(`${W}.summary.took `)).toBe(true);
    expect(one.tag).toBeNull();
    const runs = [workflowCenterRun({ runId: "r2" }), workflowCenterRun()];
    const many = workflowItemText(workflowDayItem({ runs }), t);
    expect(many.summary).toBe(t(`${W}.summary.succeededRuns`, { n: 2 }));
  });
});
