import { describe, expect, it, vi } from "vitest";
import {
  executeNodeWithPolicy,
  NodeRuntimeCancelledError,
  NodeRuntimeTimeoutError,
  nodeAbortReasonOf,
  type NodeRunRecord,
} from "./nodeRuntime";

const base = {
  nodeId: "node-1",
  nodeType: "http_request",
  container: "flow" as const,
  cancelled: () => false,
};

describe("executeNodeWithPolicy", () => {
  it("retries once and emits one normalized artifact record", async () => {
    const execute = vi
      .fn<() => Promise<Record<string, unknown>>>()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValue({
        value: 1,
        artifacts: [
          { kind: "file", uri: "file:///result.txt", name: "result.txt" },
          { invalid: true },
        ],
      });
    let record: NodeRunRecord | undefined;

    const result = await executeNodeWithPolicy({
      ...base,
      policy: { maxAttempts: 2, retryDelayMs: 0 },
      execute,
      onRecord: (next) => {
        record = next;
      },
    });

    expect(result.value).toBe(1);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(record).toMatchObject({
      status: "succeeded",
      attempts: 2,
      artifacts: [{ kind: "file", uri: "file:///result.txt", name: "result.txt" }],
    });
  });

  it("aborts and rejects a timed out attempt", async () => {
    let aborted = false;
    const promise = executeNodeWithPolicy({
      ...base,
      policy: { timeoutMs: 5, maxAttempts: 1, retryDelayMs: 0 },
      execute: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });

    await expect(promise).rejects.toBeInstanceOf(NodeRuntimeTimeoutError);
    await expect(promise).rejects.toMatchObject({ layer: "node", limitMs: 5 });
    expect(aborted).toBe(true);
  });

  it("tells the node why its signal was aborted", async () => {
    let timeoutReason: string | undefined;
    await executeNodeWithPolicy({
      ...base,
      policy: { timeoutMs: 5, maxAttempts: 1, retryDelayMs: 0 },
      execute: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            timeoutReason = nodeAbortReasonOf(signal);
            reject(signal.reason);
          });
        }),
    }).catch(() => undefined);
    expect(timeoutReason).toBe("task_timeout");

    let cancelled = false;
    let cancelReason: string | undefined;
    const cancelling = executeNodeWithPolicy({
      ...base,
      cancelled: () => cancelled,
      policy: { maxAttempts: 1, retryDelayMs: 0 },
      execute: (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            cancelReason = nodeAbortReasonOf(signal);
            reject(signal.reason);
          });
        }),
    });
    cancelled = true;
    await expect(cancelling).rejects.toBeInstanceOf(NodeRuntimeCancelledError);
    expect(cancelReason).toBe("task_cancel");
    expect(nodeAbortReasonOf(undefined)).toBe("task_cancel");
  });

  it("stops an active attempt when the container is cancelled", async () => {
    let cancelled = false;
    const promise = executeNodeWithPolicy({
      ...base,
      cancelled: () => cancelled,
      policy: { maxAttempts: 2, retryDelayMs: 0 },
      execute: () => new Promise(() => undefined),
    });
    cancelled = true;

    await expect(promise).rejects.toBeInstanceOf(NodeRuntimeCancelledError);
  });
});
