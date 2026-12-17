import type { TaskGraph } from "../../../../generated/commands";
import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const ITERATION_ERROR_STRATEGIES = ["terminate", "continue"] as const;

export function createEmptyContainerGraph(
  fields: NonNullable<
    Extract<TaskGraph["nodes"][number], { type: "start" }>["config"]
  >["fields"] = [],
): TaskGraph {
  return {
    nodes: [
      { type: "start", id: "start", config: { fields } },
      { type: "end", id: "end", config: {} },
    ],
    edges: [
      {
        from: "start",
        fromPort: fields[0]?.id ?? "trigger",
        to: "end",
        toPort: "result",
      },
    ],
    layout: {},
  };
}

export const iterationDef = defineNodeSpec({
  type: "iteration",
  label: "nodeType.iteration",
  category: "control",
  icon: "Repeat2",
  inputs: [port("items")],
  outputs: [port("results"), port("count")],
  configFields: {
    items: { kind: "string", default: "" },
    max_iterations: {
      kind: "number",
      default: 100,
      wireKey: "maxIterations",
    },
    error_strategy: {
      kind: "enum",
      options: ITERATION_ERROR_STRATEGIES,
      default: "terminate",
      wireKey: "errorStrategy",
      wireEnum: true,
    },
    subgraph: {
      kind: "graph",
      default: createEmptyContainerGraph([
        { id: "item", label: "Item", type: "text" },
        { id: "index", label: "Index", type: "number" },
      ]),
    },
  },
  maxExecutions: 1,
});
