/**
 * agent 节点定义（任务节点包，一节点一文件——设计 §6.3 / §9）。
 *
 * config 形状与生成类型 `AgentNodeConfig` 对齐（prompt / modelKey /
 * allowedTools / unattendedProfile / timeoutSecs）。执行走隐藏 thread
 * SSE（runner `runners/agentNode.ts`），无人值守裁决在 sidecar 侧。
 */
import { defineNodeSpec, THINKING_MODES } from "../../flow/nodes/defs/nodeSpec";
import { port } from "../../flow/nodes/defs/ports";
import { AGENT_DEFAULT_TIMEOUT_SECS, UNATTENDED_PROFILES } from "../constants";

export const agentNodeDef = defineNodeSpec({
  type: "agent",
  label: "nodeType.agent",
  category: "process",
  icon: "Bot",
  inputs: [port("trigger", { required: false })],
  outputs: [port("summary"), port("trigger")],
  configFields: {
    prompt: { kind: "string", default: "" },
    modelKey: { kind: "string", default: "", wireOptional: true, nullable: true },
    allowedTools: { kind: "string[]", default: [], wireOptional: true },
    unattendedProfile: {
      kind: "enum",
      options: UNATTENDED_PROFILES,
      default: "read-only",
      wireOptional: true,
      nullable: true,
    },
    timeoutSecs: {
      kind: "number",
      default: AGENT_DEFAULT_TIMEOUT_SECS,
      wireOptional: true,
      nullable: true,
    },
    reasoningEffort: {
      kind: "string",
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
  maxExecutions: 1,
});
