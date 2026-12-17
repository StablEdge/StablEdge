/**
 * script 节点定义（任务节点包，一节点一文件——设计 §4.2 / §6.3）。
 *
 * config 形状与生成类型 `ScriptNodeConfig` 对齐（runtime / scriptFile /
 * args / env / scopeDir / timeoutSecs）；脚本源码不入 config，独立落
 * `scripts/{node_id}.{py,js}`（设计 §5.1）。
 */
import { defineNodeSpec } from "../../flow/nodes/defs/nodeSpec";
import { port } from "../../flow/nodes/defs/ports";
import { SCRIPT_DEFAULT_TIMEOUT_SECS, SCRIPT_RUNTIMES } from "../constants";

export const scriptDef = defineNodeSpec({
  type: "script",
  label: "nodeType.script",
  category: "process",
  icon: "SquareTerminal",
  inputs: [port("trigger", { required: false })],
  outputs: [port("stdout"), port("trigger")],
  configFields: {
    runtime: {
      kind: "enum",
      options: SCRIPT_RUNTIMES,
      default: "python",
      wireEnum: true,
    },
    scriptFile: { kind: "string", default: "" },
    args: { kind: "string[]", default: [], wireOptional: true },
    env: { kind: "record", default: {}, wireOptional: true },
    scopeDir: { kind: "string", default: "", wireOptional: true, nullable: true },
    timeoutSecs: {
      kind: "number",
      default: SCRIPT_DEFAULT_TIMEOUT_SECS,
      wireOptional: true,
      nullable: true,
    },
    sourceDraft: { kind: "string", default: "", persist: false },
    argsDraft: { kind: "string", default: "", persist: false },
  },
  maxExecutions: 1,
});
