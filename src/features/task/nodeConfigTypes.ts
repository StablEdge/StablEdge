/**
 * Compile-time gate between NodeSpec and the Rust/specta wire contract.
 *
 * Adding or changing a persisted field must update the NodeSpec and Rust DTO
 * together; otherwise one of the exported assertions fails `tsc`.
 */
import type { TaskNode } from "../../generated/commands";
import type { ConfigOf, WireConfigOf } from "../flow/nodes/defs/nodeSpec";
import { agentNodeDef } from "./nodes-def/agentNode";
import { notifyDef } from "./nodes-def/notify";
import { remoteDef } from "./nodes-def/remote";
import { scriptDef } from "./nodes-def/script";
import { conditionDef } from "../flow/nodes/defs/condition";
import { endDef } from "../flow/nodes/defs/end";
import { humanReviewDef } from "../flow/nodes/defs/humanReview";
import { llmDef } from "../flow/nodes/defs/llm";
import { startDef } from "../flow/nodes/defs/start";
import { textInputDef } from "../flow/nodes/defs/textInput";
import { codeDef } from "../flow/nodes/defs/code";
import { delayDef } from "../flow/nodes/defs/delay";
import { httpRequestDef } from "../flow/nodes/defs/httpRequest";
import { iterationDef } from "../flow/nodes/defs/iteration";
import { loopDef } from "../flow/nodes/defs/loop";
import { templateDef } from "../flow/nodes/defs/template";
import { variableAggregatorDef } from "../flow/nodes/defs/variableAggregator";
import { imageGenDef } from "./nodes-def/imageGen";
import { videoGenDef } from "./nodes-def/videoGen";

type TaskConfig<Type extends TaskNode["type"]> =
  Extract<TaskNode, { type: Type }> extends { config?: infer Config } ? NonNullable<Config> : never;

type IsMutuallyAssignable<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false;

type Assert<Condition extends true> = Condition;

export type StartRunnerConfig = ConfigOf<typeof startDef>;
export type TextInputRunnerConfig = ConfigOf<typeof textInputDef>;
export type LlmRunnerConfig = ConfigOf<typeof llmDef>;
export type ConditionRunnerConfig = ConfigOf<typeof conditionDef>;
export type HumanReviewRunnerConfig = ConfigOf<typeof humanReviewDef>;
export type ScriptRunnerConfig = ConfigOf<typeof scriptDef>;
export type AgentRunnerConfig = ConfigOf<typeof agentNodeDef>;
export type NotifyRunnerConfig = ConfigOf<typeof notifyDef>;
export type RemoteRunnerConfig = ConfigOf<typeof remoteDef>;
export type DelayRunnerConfig = ConfigOf<typeof delayDef>;
export type CodeRunnerConfig = ConfigOf<typeof codeDef>;
export type TemplateRunnerConfig = ConfigOf<typeof templateDef>;
export type VariableAggregatorRunnerConfig = ConfigOf<typeof variableAggregatorDef>;
export type HttpRequestRunnerConfig = ConfigOf<typeof httpRequestDef>;
export type IterationRunnerConfig = ConfigOf<typeof iterationDef>;
export type LoopRunnerConfig = ConfigOf<typeof loopDef>;
export type ImageGenRunnerConfig = ConfigOf<typeof imageGenDef>;
export type VideoGenRunnerConfig = ConfigOf<typeof videoGenDef>;

export type StartWireConfig = WireConfigOf<typeof startDef>;
export type EndWireConfig = WireConfigOf<typeof endDef>;
export type TextInputWireConfig = WireConfigOf<typeof textInputDef>;
export type LlmWireConfig = WireConfigOf<typeof llmDef>;
export type ConditionWireConfig = WireConfigOf<typeof conditionDef>;
export type HumanReviewWireConfig = WireConfigOf<typeof humanReviewDef>;
export type ScriptWireConfig = WireConfigOf<typeof scriptDef>;
export type AgentWireConfig = WireConfigOf<typeof agentNodeDef>;
export type NotifyWireConfig = WireConfigOf<typeof notifyDef>;
export type RemoteWireConfig = WireConfigOf<typeof remoteDef>;
export type DelayWireConfig = WireConfigOf<typeof delayDef>;
export type CodeWireConfig = WireConfigOf<typeof codeDef>;
export type TemplateWireConfig = WireConfigOf<typeof templateDef>;
export type VariableAggregatorWireConfig = WireConfigOf<typeof variableAggregatorDef>;
export type HttpRequestWireConfig = WireConfigOf<typeof httpRequestDef>;
export type IterationWireConfig = WireConfigOf<typeof iterationDef>;
export type LoopWireConfig = WireConfigOf<typeof loopDef>;
export type ImageGenWireConfig = WireConfigOf<typeof imageGenDef>;
export type VideoGenWireConfig = WireConfigOf<typeof videoGenDef>;

export type StartWireContractIsExact = Assert<
  IsMutuallyAssignable<StartWireConfig, TaskConfig<"start">>
>;
export type EndWireContractIsExact = Assert<IsMutuallyAssignable<EndWireConfig, TaskConfig<"end">>>;
export type TextInputWireContractIsExact = Assert<
  IsMutuallyAssignable<TextInputWireConfig, TaskConfig<"text_input">>
>;
export type LlmWireContractIsExact = Assert<IsMutuallyAssignable<LlmWireConfig, TaskConfig<"llm">>>;
export type ConditionWireContractIsExact = Assert<
  IsMutuallyAssignable<ConditionWireConfig, TaskConfig<"condition">>
>;
export type HumanReviewWireContractIsExact = Assert<
  IsMutuallyAssignable<HumanReviewWireConfig, TaskConfig<"human_review">>
>;
export type ScriptWireContractIsExact = Assert<
  IsMutuallyAssignable<ScriptWireConfig, TaskConfig<"script">>
>;
export type AgentWireContractIsExact = Assert<
  IsMutuallyAssignable<AgentWireConfig, TaskConfig<"agent">>
>;
export type NotifyWireContractIsExact = Assert<
  IsMutuallyAssignable<NotifyWireConfig, TaskConfig<"notify">>
>;
export type RemoteWireContractIsExact = Assert<
  IsMutuallyAssignable<RemoteWireConfig, TaskConfig<"remote">>
>;
export type DelayWireContractIsExact = Assert<
  IsMutuallyAssignable<DelayWireConfig, TaskConfig<"delay">>
>;
export type CodeWireContractIsExact = Assert<
  IsMutuallyAssignable<CodeWireConfig, TaskConfig<"code">>
>;
export type TemplateWireContractIsExact = Assert<
  IsMutuallyAssignable<TemplateWireConfig, TaskConfig<"template">>
>;
export type VariableAggregatorWireContractIsExact = Assert<
  IsMutuallyAssignable<VariableAggregatorWireConfig, TaskConfig<"variable_aggregator">>
>;
export type HttpRequestWireContractIsExact = Assert<
  IsMutuallyAssignable<HttpRequestWireConfig, TaskConfig<"http_request">>
>;
export type IterationWireContractIsExact = Assert<
  IsMutuallyAssignable<IterationWireConfig, TaskConfig<"iteration">>
>;
export type LoopWireContractIsExact = Assert<
  IsMutuallyAssignable<LoopWireConfig, TaskConfig<"loop">>
>;
export type ImageGenWireContractIsExact = Assert<
  IsMutuallyAssignable<ImageGenWireConfig, TaskConfig<"image_gen">>
>;
export type VideoGenWireContractIsExact = Assert<
  IsMutuallyAssignable<VideoGenWireConfig, TaskConfig<"video_gen">>
>;
