/**
 * 任务场景域 runner 注册表。
 *
 * 只展开任务闭集里存在的核心 runner，不带入视频创作的 image_input /
 * video_input / preview。未登记类型 fallback 到 `execPassthrough`。
 */
import type { NodeExecutor } from "../../flow/engine/types";
import { CORE_NODE_EXECUTORS } from "../../flow/nodes/runners";
import { graphNodeFallback, pickNodeExecutors } from "../../graph-nodes/runtime/buildExecutors";
import { TASK_NODE_DEFS } from "../nodeRegistry";
import { execAgent } from "./agentNode";
import { execNotify } from "./notify";
import { execRemote } from "./remote";
import { execScript } from "./script";
import { execIteration } from "./iteration";
import { execLoop } from "./loop";
import { execMediaBlocked } from "./mediaBlocked";

export const TASK_NODE_EXECUTORS: Record<string, NodeExecutor> = {
  ...pickNodeExecutors(
    CORE_NODE_EXECUTORS,
    TASK_NODE_DEFS.map((definition) => definition.type),
  ),
  script: execScript,
  agent: execAgent,
  notify: execNotify,
  remote: execRemote,
  iteration: execIteration,
  loop: execLoop,
  image_gen: execMediaBlocked,
  video_gen: execMediaBlocked,
};

export { graphNodeFallback as execPassthrough };
