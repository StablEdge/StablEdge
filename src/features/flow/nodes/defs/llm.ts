import { defineNodeSpec, LLM_OUTPUT_FORMATS, THINKING_MODES, type ConfigOf } from "./nodeSpec";
import { port } from "./ports";

export const llmDef = defineNodeSpec({
  type: "llm",
  label: "nodeType.llm",
  category: "ai",
  icon: "Brain",
  inputs: [port("context"), port("data", { dataType: "object", required: false }), port("image")],
  outputs: [port("text"), port("structured")],
  configFields: {
    model: { kind: "string", default: "" },
    prompt: { kind: "string", default: "" },
    system_prompt: {
      kind: "string",
      wireKey: "systemPrompt",
      default: "",
      wireOptional: true,
    },
    output_format: {
      kind: "enum",
      wireKey: "outputFormat",
      options: LLM_OUTPUT_FORMATS,
      default: "text",
      wireOptional: true,
      nullable: true,
    },
    temperature: {
      kind: "number",
      default: "",
      emptyAllowed: true,
      wireOptional: true,
      nullable: true,
    },
    reasoning_effort: {
      kind: "string",
      wireKey: "reasoningEffort",
      default: "",
      wireOptional: true,
      nullable: true,
    },
    thinking: {
      kind: "enum",
      options: THINKING_MODES,
      default: "auto",
      wireOptional: true,
      nullable: true,
    },
  },
  maxExecutions: 20,
});

export type LlmRunnerConfig = ConfigOf<typeof llmDef>;
