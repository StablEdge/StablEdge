import { defineNodeSpec, type ConfigOf } from "./nodeSpec";
import { port } from "./ports";

export const textInputDef = defineNodeSpec({
  type: "text_input",
  label: "nodeType.text_input",
  category: "input",
  icon: "Type",
  inputs: [port("trigger")],
  outputs: [port("text")],
  configFields: {
    content: { kind: "string", default: "", wireOptional: true },
    max_length: {
      kind: "number",
      wireKey: "maxLength",
      default: 0,
      wireOptional: true,
      nullable: true,
    },
  },
  maxExecutions: 1,
});

export type TextInputRunnerConfig = ConfigOf<typeof textInputDef>;
