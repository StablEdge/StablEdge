/**
 * notify 节点定义（任务节点包，一节点一文件——设计 §6.3 / §11）。
 *
 * config 形状与生成类型 `NotifyNodeConfig` 对齐（title / body）；执行走
 * `platform/notification.ts` 统一封装（best-effort，不阻断任务链）。
 */
import { defineNodeSpec } from "../../flow/nodes/defs/nodeSpec";
import { port } from "../../flow/nodes/defs/ports";

export const notifyDef = defineNodeSpec({
  type: "notify",
  label: "nodeType.notify",
  category: "output",
  icon: "Bell",
  inputs: [
    port("trigger", { required: false }),
    port("input", { dataType: "text", required: false, labelKey: "port.text" }),
  ],
  outputs: [port("trigger")],
  configFields: {
    title: { kind: "string", default: "" },
    body: { kind: "string", default: "", wireOptional: true },
  },
  maxExecutions: 1,
});
