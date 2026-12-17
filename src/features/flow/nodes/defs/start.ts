import { defineNodeSpec, type ConfigOf } from "./nodeSpec";
import { port } from "./ports";

export const startDef = defineNodeSpec({
  type: "start",
  label: "nodeType.start",
  category: "input",
  icon: "Play",
  inputs: [],
  outputs: [port("trigger")],
  configFields: {
    fields: {
      kind: "fields",
      default: [],
      wireOptional: true,
    },
  },
  invariants: { anchor: true, unique: true, dynamicOutputsFrom: "fields" },
  maxExecutions: 1,
});

export type StartRunnerConfig = ConfigOf<typeof startDef>;
