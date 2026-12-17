/**
 * remote 节点：把上游文本发到远端控制（IM / webhook）已放行会话。
 *
 * 与 notify 对称——notify 走本机系统通知，本节点走渠道出站。执行落
 * `channel_send_text`，只投递 allowlist 内的 peer。
 */
import { defineNodeSpec } from "../../flow/nodes/defs/nodeSpec";
import { port } from "../../flow/nodes/defs/ports";

export const remoteDef = defineNodeSpec({
  type: "remote",
  label: "nodeType.remote",
  category: "output",
  icon: "Share2",
  inputs: [
    port("trigger", { required: false }),
    port("input", { dataType: "text", required: false, labelKey: "port.text" }),
  ],
  outputs: [port("trigger")],
  configFields: {
    provider: { kind: "string", default: "" },
    accountId: { kind: "string", default: "" },
    peerId: { kind: "string", default: "" },
    body: { kind: "string", default: "", wireOptional: true },
  },
  maxExecutions: 1,
});
