import { CONDITION_LOGICAL_OPERATORS, defineNodeSpec } from "./nodeSpec";
import { createEmptyContainerGraph } from "./iteration";
import { port } from "./ports";

export const loopDef = defineNodeSpec({
  type: "loop",
  label: "nodeType.loop",
  category: "control",
  icon: "RefreshCw",
  inputs: [port("input", { required: false })],
  outputs: [port("output"), port("passes")],
  configFields: {
    logical_operator: {
      kind: "enum",
      options: CONDITION_LOGICAL_OPERATORS,
      default: "and",
      wireKey: "logicalOperator",
      wireOptional: true,
      wireEnum: true,
    },
    break_conditions: {
      kind: "clauses",
      default: [],
      wireKey: "breakConditions",
      wireOptional: true,
    },
    max_loops: {
      kind: "number",
      default: 10,
      wireKey: "maxLoops",
    },
    subgraph: {
      kind: "graph",
      default: createEmptyContainerGraph([
        { id: "previous", label: "Previous", type: "text" },
        { id: "pass", label: "Pass", type: "number" },
      ]),
    },
  },
  maxExecutions: 1,
});
