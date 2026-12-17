import { describe, expect, it } from "vitest";
import { resolveNodeRuntimePolicy } from "./policyRegistry";

describe("resolveNodeRuntimePolicy", () => {
  it("uses node config overrides with bounded attempts", () => {
    expect(
      resolveNodeRuntimePolicy("http_request", {
        timeout_secs: 12,
        retry_count: 2,
      }),
    ).toMatchObject({
      timeoutMs: 12_000,
      maxAttempts: 3,
      retryDelayMs: 500,
    });
  });

  it("reports where the timeout limit came from", () => {
    expect(resolveNodeRuntimePolicy("agent", { timeoutSecs: 240 })).toMatchObject({
      timeoutMs: 240_000,
      timeoutSource: "config",
    });
    // agent 缺省与节点表单默认（AGENT_DEFAULT_TIMEOUT_SECS=900）一致，llm 有 registry 兜底上限。
    expect(resolveNodeRuntimePolicy("agent", {})).toMatchObject({
      timeoutMs: 900_000,
      timeoutSource: "registry",
    });
    expect(resolveNodeRuntimePolicy("llm", {})).toMatchObject({
      timeoutMs: 600_000,
      timeoutSource: "registry",
    });
    expect(resolveNodeRuntimePolicy("missing", {}).timeoutSource).toBeUndefined();
  });

  it("falls back safely for unknown nodes", () => {
    expect(resolveNodeRuntimePolicy("missing", {})).toEqual({
      timeoutMs: undefined,
      maxAttempts: 1,
      retryDelayMs: 500,
    });
  });
});
