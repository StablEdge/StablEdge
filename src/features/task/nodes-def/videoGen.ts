import { defineNodeSpec } from "../../flow/nodes/defs/nodeSpec";
import { port } from "../../flow/nodes/defs/ports";
import { VIDEO_GEN_DEFAULT_TIMEOUT_SECS } from "../constants";

/**
 * Task 视频生成节点契约。
 *
 * 本阶段不接入旧 videoBackend 或 sidecar VIDEO proxy；配置字段只为后续
 * DAB/model-hub job runner 预留。
 */
export const videoGenDef = defineNodeSpec({
  type: "video_gen",
  label: "nodeType.video_gen",
  category: "ai",
  icon: "Video",
  inputs: [
    port("prompt"),
    port("image", { required: false }),
    port("trigger", { required: false }),
  ],
  outputs: [port("video", { required: true }), port("trigger")],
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
    aspect_ratio: {
      kind: "string",
      wireKey: "aspectRatio",
      default: "16:9",
      wireOptional: true,
      nullable: true,
    },
    duration_sec: {
      kind: "number",
      wireKey: "durationSec",
      default: 5,
      wireOptional: true,
      nullable: true,
    },
    timeout_secs: {
      kind: "number",
      wireKey: "timeoutSecs",
      default: VIDEO_GEN_DEFAULT_TIMEOUT_SECS,
      wireOptional: true,
      nullable: true,
    },
  },
  execution: "blocked",
  maxExecutions: 1,
});
