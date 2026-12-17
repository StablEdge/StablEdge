/**
 * Flow 核心节点定义聚合（双域共享的图原语）。
 *
 * 任务专属（iteration / loop / script / agent / notify）与视频专属
 * （image_input 等）不进本表，由各场景域自行组装。
 */
import type { NodeTypeDefinition } from "../../../../types/workflow";
import { startDef } from "./start";
import { endDef } from "./end";
import { textInputDef } from "./textInput";
import { llmDef } from "./llm";
import { codeDef } from "./code";
import { httpRequestDef } from "./httpRequest";
import { conditionDef } from "./condition";
import { delayDef } from "./delay";
import { humanReviewDef } from "./humanReview";

export const CORE_NODE_DEFS: readonly NodeTypeDefinition[] = [
  startDef,
  endDef,
  textInputDef,
  llmDef,
  codeDef,
  httpRequestDef,
  conditionDef,
  delayDef,
  humanReviewDef,
];
