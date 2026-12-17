import { defineNodeSpec } from "../../flow/nodes/defs/nodeSpec";
import { port } from "../../flow/nodes/defs/ports";
import { IMAGE_GEN_DEFAULT_TIMEOUT_SECS } from "../constants";

/**
 * Task 图片生成节点契约。
 *
 * DAB/model-hub 尚未接入，节点当前只允许配置和持久化；`execution: blocked`
 * 由任务运行 preflight 统一拒绝，禁止回退成 passthrough 假成功。
 */
export const imageGenDef = defineNodeSpec({
  type: "image_gen",
  label: "nodeType.image_gen",
  category: "ai",
  icon: "Image",
  inputs: [port("prompt"), port("trigger", { required: false })],
  outputs: [port("image", { required: true }), port("trigger")],
  configFields: {
    output_dir: { kind: "string", wireKey: "outputDir", default: "" },
    prompt: { kind: "string", default: "", wireOptional: true, nullable: true },
    model_key: {
      kind: "string",
      wireKey: "modelKey",
      default: "",
      wireOptional: true,
      nullable: true,
    },
    timeout_secs: {
      kind: "number",
      wireKey: "timeoutSecs",
      default: IMAGE_GEN_DEFAULT_TIMEOUT_SECS,
      wireOptional: true,
      nullable: true,
    },
  },
  execution: "blocked",
  maxExecutions: 1,
});
