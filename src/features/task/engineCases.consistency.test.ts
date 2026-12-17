/**
 * 前端引擎与宿主 Rust 引擎的一致性夹具（`__fixtures__/engineCases.json`）。
 *
 * 同一份夹具也由 `src-tauri/src/task_engine/engine_cases_tests.rs` 读取；两边都按夹具断言整次状态、
 * 节点执行顺序与状态、节点输出预览。改夹具时两边一起跑。
 */
import { describe, expect, it } from "vitest";
import engineCases from "./__fixtures__/engineCases.json";
import { runTaskNow } from "./runTask";
import type { TaskDefinition, TaskGraph } from "./types";

interface EngineCase {
  name: string;
  startInputs: Record<string, unknown>;
  graph: Omit<TaskGraph, "layout">;
  expect: {
    status: string;
    nodes: [string, string][];
    outputs: Record<string, unknown>;
  };
}

const EPOCH = new Date(0).toISOString();

function definitionOf(engineCase: EngineCase): TaskDefinition {
  return {
    schemaVersion: 1,
    id: "engine-case",
    name: engineCase.name,
    enabled: false,
    schedule: null,
    workspace: null,
    createdAt: EPOCH,
    updatedAt: EPOCH,
    graph: { ...engineCase.graph, layout: {} } as TaskGraph,
  };
}

describe("engine consistency fixture", () => {
  for (const engineCase of engineCases.cases as unknown as EngineCase[]) {
    it(engineCase.name, async () => {
      const record = await runTaskNow(definitionOf(engineCase), {
        startInputs: engineCase.startInputs,
      });
      const runs = record.nodeRuns ?? [];
      expect(record.status).toBe(engineCase.expect.status);
      expect(runs.map((run) => [run.nodeId, run.status])).toEqual(engineCase.expect.nodes);
      for (const [nodeId, outputs] of Object.entries(engineCase.expect.outputs)) {
        const preview = runs.find((run) => run.nodeId === nodeId)?.outputsPreview;
        expect(preview, nodeId).toBeTruthy();
        expect(JSON.parse(preview ?? "null"), nodeId).toEqual(outputs);
      }
    });
  }
});
