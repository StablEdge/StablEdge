import { describe, expect, it } from "vitest";
import exported from "../../../../protocol/node-v1/task-builder-schemas.json";
import { TASK_NODE_DEFS } from "../nodeRegistry";
import { buildTaskBuilderSchemaDocument, TASK_BUILDER_SCHEMA_VERSION } from "./taskBuilderSchemas";

// 生成物和 NodeSpec 真源逐字一致；不一致时重跑 scripts/gen-task-builder-schemas.mjs。
describe("task-builder-schemas.json", () => {
  it("matches the NodeSpec-derived document", () => {
    const expected: unknown = JSON.parse(JSON.stringify(buildTaskBuilderSchemaDocument()));
    expect(exported).toEqual(expected);
  });

  it("covers every task node type with the current schema version", () => {
    expect(exported.schemaVersion).toBe(TASK_BUILDER_SCHEMA_VERSION);
    const exportedTypes = exported.nodes.map((node) => node.type).sort();
    expect(exportedTypes).toEqual(TASK_NODE_DEFS.map((spec) => spec.type).sort());
  });
});
