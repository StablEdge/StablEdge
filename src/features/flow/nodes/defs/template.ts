import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const templateDef = defineNodeSpec({
  type: "template",
  label: "nodeType.template",
  category: "process",
  icon: "Braces",
  inputs: [port("data", { required: false })],
  outputs: [port("text")],
  configFields: {
    template: { kind: "string", default: "" },
  },
  maxExecutions: 20,
});
