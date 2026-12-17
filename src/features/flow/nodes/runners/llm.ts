/**
 * P7-3 抽出：llm runner（含图片多模态分支）。
 *
 * 行为保持原状：
 * - 文本拼接 `context + data + prompt`，至少一个非空或带图，否则报错。
 * - 图片走 `data:` / `http(s):` / 本地路径转 data url 三种来源。
 * - 请求与 SSE 解析见 `llmStream.ts`；按 50 字符一档的近似映射推进进度。
 * - structured 模式尝试一次 JSON 解析，失败 fallback 到原文。
 * - 运行时的超时 / 取消原样抛出（不包成「请求未能完成」），其余失败包一层友好提示并保留
 *   cause，日志里写出真实原因。
 */
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { tTasks } from "../../../../i18n/t";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { resolveModelEffort, useModelStore } from "../../../../stores/modelStore";
import { isLocalPath } from "../../../../utils/localFileUrl";
import {
  NodeRuntimeCancelledError,
  NodeRuntimeTimeoutError,
} from "../../../graph-nodes/runtime/nodeRuntime";
import { resolveConfigString, resolveTemplateValue } from "../../engine/inputResolver";
import type { ExecContext } from "../../engine/types";
import type { LlmRunnerConfig } from "../defs/llm";
import { streamLlmChat } from "./llmStream";

const PROGRESS_REQUESTING = 20;
const PROGRESS_STREAMING_MAX = 85;
const PROGRESS_DONE = 90;
const CHARS_PER_PROGRESS_POINT = 50;

/** 运行时自己的中止（超时 / 取消）或服务端分层超时：原样交给运行时记录。 */
function isRuntimeStop(error: unknown, signal: AbortSignal | undefined): boolean {
  return (
    error instanceof NodeRuntimeTimeoutError ||
    error instanceof NodeRuntimeCancelledError ||
    signal?.aborted === true
  );
}

async function toDataUrlIfLocal(path: string): Promise<string> {
  if (!path || /^https?:\/\//.test(path) || /^data:/.test(path)) return path;
  if (!isLocalPath(path)) return path;
  return invokeCmd(CMD.FS_READ_AS_DATA_URL, { path });
}

async function resolveImageDataUrl(
  raw: unknown,
  outputs: Map<string, Record<string, unknown>>,
): Promise<string | null> {
  const resolved = resolveTemplateValue(raw, outputs);
  const str = typeof resolved === "string" ? resolved.trim() : "";
  if (!str) return null;
  if (/^data:image\//.test(str)) return str;
  if (/^https?:\/\//.test(str)) return str;
  return toDataUrlIfLocal(str);
}

type MessageContent =
  | string
  | Array<{ type: string; text?: string; image_url?: { url: string; detail?: string } }>;

export async function execLlm(
  node: Node<WorkflowNodeData>,
  inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const cfg = node.data.config as LlmRunnerConfig;
  const modelKey = String(cfg.model ?? "").trim();
  const systemPrompt = resolveConfigString(cfg.system_prompt ?? "", ctx.outputs);
  const outputFormat = String(cfg.output_format ?? "text");
  const rawTemp = cfg.temperature;
  const configuredEffort =
    typeof cfg.reasoning_effort === "string" && cfg.reasoning_effort.trim()
      ? cfg.reasoning_effort.trim()
      : "";
  const thinkingOff = cfg.thinking === "off";
  const modelState = useModelStore.getState();
  if (
    !modelKey ||
    modelKey === "auto" ||
    !modelState.models.some((model) => model.key === modelKey)
  ) {
    throw new Error(tTasks("runner.modelRequired"));
  }
  const reasoningEffort = thinkingOff
    ? ""
    : (resolveModelEffort(
        modelState.models,
        modelKey,
        configuredEffort ? { [modelKey]: configuredEffort } : {},
      ) ?? "");

  const promptCfg = resolveConfigString(cfg.prompt ?? "", ctx.outputs);
  let userText = "";
  if (inputs.context) userText += String(inputs.context);
  if (inputs.data) {
    const dataStr =
      typeof inputs.data === "string" ? inputs.data : JSON.stringify(inputs.data, null, 2);
    userText += (userText ? "\n\n" : "") + dataStr;
  }
  if (promptCfg) {
    userText += (userText ? "\n\n" : "") + promptCfg;
  }

  const rawImageSrc = inputs.image || "";
  const imageDataUrl = await resolveImageDataUrl(rawImageSrc, ctx.outputs);
  const hasImage = !!imageDataUrl;

  if (!userText.trim() && !hasImage) {
    throw new Error(tTasks("runner.llmNoInput"));
  }

  const messages: Array<{ role: string; content: MessageContent }> = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt });

  if (hasImage) {
    const parts: Array<{
      type: string;
      text?: string;
      image_url?: { url: string; detail?: string };
    }> = [];
    if (userText.trim()) {
      parts.push({ type: "text", text: userText });
    }
    parts.push({ type: "image_url", image_url: { url: imageDataUrl!, detail: "auto" } });
    messages.push({ role: "user", content: parts });
    ctx.log(node.id, "info", tTasks("runner.llmWithImage"));
  } else {
    messages.push({ role: "user", content: userText });
  }

  ctx.log(node.id, "info", tTasks("runner.llmCalling", { model: modelKey }));
  ctx.updateProgress(node.id, PROGRESS_REQUESTING);

  const params: Record<string, unknown> = {};
  if (rawTemp !== undefined && rawTemp !== null && rawTemp !== "") {
    params.temperature = Number(rawTemp);
  }
  if (thinkingOff) {
    // 不发这个字段等于交给模型默认，会思考的模型照样思考。要真关只能显式发 disabled。
    params.thinking = "disabled";
  } else if (reasoningEffort) {
    params.thinking = "enabled";
    params.reasoning_effort = reasoningEffort;
  }

  let content = "";
  const log = (level: "info" | "warn" | "error", message: string) =>
    ctx.log(node.id, level, message);
  try {
    await streamLlmChat(
      { model_key: modelKey, messages, params, attempt_id: crypto.randomUUID() },
      {
        signal: ctx.signal,
        log,
        onDelta: (delta) => {
          content += delta;
          const progress =
            PROGRESS_REQUESTING + Math.floor(content.length / CHARS_PER_PROGRESS_POINT);
          ctx.updateProgress(node.id, Math.min(progress, PROGRESS_STREAMING_MAX));
        },
      },
    );
  } catch (err: unknown) {
    if (isRuntimeStop(err, ctx.signal)) {
      throw ctx.signal?.aborted && ctx.signal.reason instanceof Error ? ctx.signal.reason : err;
    }
    // 真实原因留在 cause 里，引擎写失败日志时会沿 cause 链展开。
    throw new Error(tTasks(hasImage ? "runner.llmFailedWithImage" : "runner.llmFailed"), {
      cause: err,
    });
  }

  log("info", tTasks("runner.llmDone", { chars: content.length }));
  ctx.updateProgress(node.id, PROGRESS_DONE);

  if (outputFormat === "structured") {
    try {
      const parsed = JSON.parse(content);
      return { text: content, structured: parsed };
    } catch {
      return { text: content, structured: content };
    }
  }

  return { text: content, structured: content };
}
