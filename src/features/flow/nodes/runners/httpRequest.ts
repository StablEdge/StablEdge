import type { Node } from "@xyflow/react";
import type { FlowHttpResponse } from "../../../../generated/commands";
import { CMD } from "../../../../platform/commands";
import { invokeCommand } from "../../../../platform/invoke";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { resolveConfigString } from "../../engine/inputResolver";
import type { ExecContext } from "../../engine/types";

export async function execHttpRequest(
  node: Node<WorkflowNodeData>,
  _inputs: Record<string, unknown>,
  ctx: ExecContext,
): Promise<Record<string, unknown>> {
  const config = node.data.config;
  const headers = Object.fromEntries(
    Object.entries((config.headers ?? {}) as Record<string, string>).map(([key, value]) => [
      key,
      resolveConfigString(value, ctx.outputs),
    ]),
  );
  const bodyType = String(config.body_type ?? "none");
  if (
    bodyType === "json" &&
    !Object.keys(headers).some((key) => key.toLowerCase() === "content-type")
  ) {
    headers["content-type"] = "application/json";
  } else if (
    bodyType === "form" &&
    !Object.keys(headers).some((key) => key.toLowerCase() === "content-type")
  ) {
    headers["content-type"] = "application/x-www-form-urlencoded";
  }

  const request = {
    method: String(config.method ?? "GET"),
    url: resolveConfigString(config.url ?? "", ctx.outputs),
    headers,
    body: bodyType === "none" ? "" : resolveConfigString(config.body ?? "", ctx.outputs),
    timeoutSecs:
      config.timeout_secs === "" || config.timeout_secs == null
        ? undefined
        : Number(config.timeout_secs),
  };
  const response = await invokeCommand<FlowHttpResponse>(CMD.FLOW_HTTP_REQUEST, {
    input: request,
  });
  return {
    body: response.body,
    status_code: response.status,
    headers: response.headers,
    truncated: response.truncated,
  };
}
