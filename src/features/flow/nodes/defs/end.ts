import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const endDef = defineNodeSpec({
  type: "end",
  label: "nodeType.end",
  category: "output",
  icon: "Square",
  inputs: [port("result")],
  outputs: [],
  configFields: {},
  invariants: { anchor: true, unique: true },
  maxExecutions: 1,
});
