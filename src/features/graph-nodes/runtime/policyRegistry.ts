import registry from "../../../../protocol/node-v1/registry.json";
import type { NodeRuntimePolicy, NodeTimeoutSource } from "./nodeRuntime";

interface PolicyObject {
  default_ms?: number;
  max_ms?: number;
  max_attempts?: number;
  backoff_ms?: number;
}

export function resolveNodeRuntimePolicy(
  nodeType: string,
  config: Record<string, unknown>,
): NodeRuntimePolicy {
  const spec = registry.nodes.find((node) => node.type === nodeType);
  const timeout = (spec?.timeout_policy ?? {}) as PolicyObject;
  const retry = (spec?.retry_policy ?? {}) as PolicyObject;
  const configuredTimeoutSeconds = Number(config.timeout_secs ?? config.timeoutSecs);
  const configuredRetries = Number(config.retry_count ?? config.retryCount);
  const fromConfig = Number.isFinite(configuredTimeoutSeconds) && configuredTimeoutSeconds > 0;
  const timeoutMs = fromConfig ? configuredTimeoutSeconds * 1000 : timeout.default_ms;
  const maxTimeout = positiveInteger(timeout.max_ms, 30 * 60 * 1000);
  const timeoutSource: NodeTimeoutSource | undefined = fromConfig
    ? "config"
    : timeoutMs === undefined
      ? undefined
      : "registry";

  return {
    timeoutMs: timeoutMs === undefined ? undefined : Math.max(1, Math.min(maxTimeout, timeoutMs)),
    ...(timeoutSource ? { timeoutSource } : {}),
    maxAttempts:
      Number.isFinite(configuredRetries) && configuredRetries >= 0
        ? Math.trunc(configuredRetries) + 1
        : positiveInteger(retry.max_attempts, 1),
    retryDelayMs: positiveInteger(retry.backoff_ms, 500),
  };
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && Number(value) > 0 ? Math.trunc(Number(value)) : fallback;
}
