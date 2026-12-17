import type { HistoryEntry } from "../../../entities/chat/types";
import { getBuilderWritableKeys } from "../../flow/nodes/defs/nodeSpec";
import { taskNodeLabel } from "../graphAdapter";
import { TASK_NODE_DEFS } from "../nodeRegistry";
import { loadTaskBuilderResources } from "./taskBuilderResources";
import type { TaskBuilderShellPolicy } from "./taskBuilderTypes";

interface TaskBuilderRequestInput {
  threadId: string;
  streamId: string;
  taskId: string;
  prompt: string;
  graph: Record<string, unknown>;
  history: HistoryEntry[];
  modelKey: string;
  enableThinking: boolean;
  reasoningEffort?: string;
  shellPolicy: TaskBuilderShellPolicy;
}

export const nodeSchemas = () =>
  TASK_NODE_DEFS.map((definition) => ({
    type: definition.type,
    label: taskNodeLabel(definition.type),
    inputs: definition.inputs.map((port) => ({
      id: port.id,
      dataType: port.dataType,
      required: port.required,
      cardinality: port.cardinality,
    })),
    outputs: definition.outputs.map((port) => ({
      id: port.id,
      dataType: port.dataType,
      required: port.required,
      cardinality: port.cardinality,
    })),
    configSchema: definition.configSchema,
    configFields: Object.fromEntries(
      Object.entries(definition.configFields).map(([key, field]) => [
        key,
        {
          kind: field.kind,
          wireKey: field.wireKey ?? key,
          persist: field.persist !== false,
          builderWritable: field.builderWritable !== false,
          default: field.default,
          ...(field.options ? { enum: field.options } : {}),
        },
      ]),
    ),
    builderWritableKeys: getBuilderWritableKeys(definition),
    invariants: definition.invariants ?? {},
  }));

export async function buildTaskBuilderAgentRequest(input: TaskBuilderRequestInput) {
  const resources = await loadTaskBuilderResources(input.modelKey);
  return {
    message: input.prompt,
    thread_id: input.threadId,
    stream_id: input.streamId,
    model_key: input.modelKey,
    chat_mode: "agent",
    history: input.history,
    enable_thinking: input.enableThinking,
    reasoning_effort: input.reasoningEffort,
    task_builder: true,
    task_builder_shell_policy: input.shellPolicy,
    task_builder_context: {
      task_id: input.taskId,
      node_schemas: nodeSchemas(),
      graph: input.graph,
      resources,
    },
  };
}
