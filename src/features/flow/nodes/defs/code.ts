import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const CODE_LANGUAGES = ["javascript", "python"] as const;

export const codeDef = defineNodeSpec({
  type: "code",
  label: "nodeType.code",
  category: "process",
  icon: "Code2",
  inputs: [port("input")],
  outputs: [port("output")],
  configFields: {
    language: {
      kind: "enum",
      options: CODE_LANGUAGES,
      default: "javascript",
      wireEnum: true,
    },
    code: { kind: "string", default: "return input;" },
  },
  maxExecutions: 20,
});
