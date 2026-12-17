/**
 * Flow 核心节点 runner 聚合。
 *
 * 未登记类型 fallback 到 [`execPassthrough`]。
 */
import type { NodeExecutor } from "../../engine/types";
import { execStart } from "./start";
import { execEnd } from "./end";
import { execTextInput } from "./textInput";
import { execDelay } from "./delay";
import { execPassthrough } from "./passthrough";
import { execLlm } from "./llm";
import { execCode } from "./code";
import { execHumanReview } from "./humanReview";
import { execCondition } from "./condition";
import { execHttpRequest } from "./httpRequest";
import { execTemplate } from "./template";
import { execVariableAggregator } from "./variableAggregator";

export const CORE_NODE_EXECUTORS: Record<string, NodeExecutor> = {
  start: execStart,
  end: execEnd,
  text_input: execTextInput,
  llm: execLlm,
  delay: execDelay,
  human_review: execHumanReview,
  condition: execCondition,
  code: execCode,
  http_request: execHttpRequest,
  template: execTemplate,
  variable_aggregator: execVariableAggregator,
};

export { execPassthrough };
