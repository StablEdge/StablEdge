import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const AGGREGATOR_STRATEGIES = ["first", "join", "list"] as const;

export const variableAggregatorDef = defineNodeSpec({
  type: "variable_aggregator",
  label: "nodeType.variable_aggregator",
  category: "process",
  icon: "Combine",
  inputs: [port("inputs")],
  outputs: [port("output")],
  configFields: {
    strategy: {
      kind: "enum",
      options: AGGREGATOR_STRATEGIES,
      default: "first",
      wireEnum: true,
    },
    separator: {
      kind: "string",
      default: "\n",
      wireOptional: true,
      nullable: true,
    },
  },
  maxExecutions: 20,
});
