import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const humanReviewDef = defineNodeSpec({
  type: "human_review",
  label: "nodeType.human_review",
  category: "control",
  icon: "ShieldCheck",
  inputs: [port("input")],
  outputs: [port("output")],
  configFields: {
    instruction: { kind: "string", default: "", wireOptional: true },
  },
  maxExecutions: 10,
});
