import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const delayDef = defineNodeSpec({
  type: "delay",
  label: "nodeType.delay",
  category: "control",
  icon: "Clock",
  inputs: [port("data")],
  outputs: [port("data")],
  configFields: {
    delay_sec: { kind: "number", default: 5, wireKey: "delaySecs" },
  },
  maxExecutions: 20,
});
