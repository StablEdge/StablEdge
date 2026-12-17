import { describe, expect, it } from "vitest";
import { createRunTraceCollector, RUN_TRACE_MAX_LOGS } from "./runTrace";
import {
  clipPersistedText,
  inferValueType,
  NODE_OUTPUTS_PREVIEW_MAX_CHARS,
  persistLogsJson,
  persistOutputsPreview,
  previewValue,
  RUN_LOGS_MAX_CHARS,
  traceVariables,
} from "./runTraceFormat";

describe("createRunTraceCollector", () => {
  it("assigns seq in first-running order", () => {
    const collector = createRunTraceCollector({
      now: () => 1000,
      describe: (id) => ({ nodeType: id, label: id }),
    });
    collector.onNodeStatus("start", "running", { inputData: {} });
    collector.onNodeStatus("llm", "running", { inputData: { context: "hi" } });
    collector.onNodeStatus("start", "success", {
      outputData: { trigger: true },
      durationMs: 5,
    });
    collector.onNodeStatus("llm", "success", { outputData: { text: "ok" }, durationMs: 12 });

    const steps = collector.snapshot().steps;
    expect(steps.map((step) => [step.seq, step.nodeId, step.status])).toEqual([
      [1, "start", "success"],
      [2, "llm", "success"],
    ]);
    expect(steps[1].inputs).toEqual({ context: "hi" });
    expect(steps[1].outputs).toEqual({ text: "ok" });
    expect(steps[1].durationMs).toBe(12);
  });

  it("records skipped nodes that never entered running", () => {
    const collector = createRunTraceCollector({ now: () => 10 });
    collector.onNodeStatus("end", "skipped", { inputData: {}, outputData: {} });
    const [step] = collector.snapshot().steps;
    expect(step.seq).toBe(1);
    expect(step.status).toBe("skipped");
    expect(step.finishedAt).toBe(10);
  });

  it("keeps the error message on a failed step", () => {
    const collector = createRunTraceCollector({ now: () => 1 });
    collector.onNodeStatus("llm", "running");
    collector.onNodeStatus("llm", "error", { error: "引用变量不可用: {{gone.text}}" });
    expect(collector.snapshot().steps[0]).toMatchObject({
      status: "error",
      error: "引用变量不可用: {{gone.text}}",
    });
  });

  it("treats extra running updates as progress, not a new step", () => {
    const collector = createRunTraceCollector({ now: () => 1 });
    collector.onNodeStatus("agent", "running", { inputData: { trigger: true } });
    collector.onNodeStatus("agent", "running", { progress: 50 });
    expect(collector.snapshot().steps).toHaveLength(1);
    expect(collector.snapshot().steps[0].inputs).toEqual({ trigger: true });
  });

  it("splits container scope off the node id", () => {
    const collector = createRunTraceCollector({
      describe: (id) => (id === "start" ? { nodeType: "start", label: "开始" } : undefined),
    });
    collector.onNodeStatus("loop/0/start", "running");
    collector.onNodeStatus("loop/0/start", "success", { outputData: { trigger: true } });
    const [step] = collector.snapshot().steps;
    expect(step.nodeId).toBe("loop/0/start");
    expect(step.scope).toBe("loop/0");
    expect(step.nodeType).toBe("start");
    expect(step.label).toBe("开始");
  });

  it("caps the log buffer at the most recent lines", () => {
    const collector = createRunTraceCollector({ maxLogs: 3, now: () => 1 });
    collector.onLog("a", "info", "1");
    collector.onLog("a", "info", "2");
    collector.onLog("a", "info", "3");
    collector.onLog("a", "error", "4");
    expect(collector.snapshot().logs.map((entry) => entry.message)).toEqual(["2", "3", "4"]);
    expect(RUN_TRACE_MAX_LOGS).toBeGreaterThan(3);
  });

  it("finalize closes steps still running and leaves finished ones alone", () => {
    let at = 1;
    const collector = createRunTraceCollector({ now: () => at });
    collector.onNodeStatus("done", "running");
    collector.onNodeStatus("done", "success");
    collector.onNodeStatus("loop/0/inner", "running");
    at = 41;
    collector.finalize("cancelled", null);
    const steps = collector.snapshot().steps;
    expect(steps.map((step) => step.status)).toEqual(["success", "cancelled"]);
    expect(steps[1]).toMatchObject({ finishedAt: 41, durationMs: 40, error: null });
    // 再收一次不产生变化。
    collector.finalize("error", "late");
    expect(collector.snapshot().steps[1]?.status).toBe("cancelled");
  });
});

describe("runTraceFormat", () => {
  it("infers value types and flattens variables by last write", () => {
    expect(inferValueType({ a: 1 })).toBe("object");
    expect(inferValueType([1])).toBe("array");
    expect(previewValue("x".repeat(200)).endsWith("…")).toBe(true);
    const variables = traceVariables([
      {
        seq: 1,
        nodeId: "llm",
        scope: null,
        nodeType: "llm",
        label: "LLM",
        status: "success",
        startedAt: 0,
        finishedAt: 1,
        durationMs: 1,
        inputs: {},
        outputs: { text: "old" },
        error: null,
      },
      {
        seq: 2,
        nodeId: "llm",
        scope: null,
        nodeType: "llm",
        label: "LLM",
        status: "success",
        startedAt: 2,
        finishedAt: 3,
        durationMs: 1,
        inputs: {},
        outputs: { text: "new", structured: { ok: true } },
        error: null,
      },
    ]);
    expect(variables.map((item) => [item.ref, item.preview])).toEqual([
      ["{{llm.structured}}", '{ "ok": true }'],
      ["{{llm.text}}", "new"],
    ]);
  });

  it("clips persisted outputs and logs with a truncated marker", () => {
    const huge = { body: "x".repeat(NODE_OUTPUTS_PREVIEW_MAX_CHARS) };
    const preview = persistOutputsPreview(huge) ?? "";
    expect(preview.endsWith("…")).toBe(true);
    expect(preview.length).toBe(NODE_OUTPUTS_PREVIEW_MAX_CHARS);
    expect(persistOutputsPreview({})).toBeNull();

    const logs = persistLogsJson([
      { timestamp: 1, level: "info", nodeId: "a", message: "y".repeat(RUN_LOGS_MAX_CHARS) },
    ]);
    expect(logs?.endsWith("…")).toBe(true);
    expect(clipPersistedText("abc", 3)).toBe("abc");
  });
});
