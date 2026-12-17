import { describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import {
  bridgeDeadlineMs,
  PAYLOAD_TOO_LARGE_HINT,
  payloadTooLargeError,
  postBridgeError,
  workerRequestState,
} from "./bridgeMessaging";
import { DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS, MAX_PLUGIN_WORKER_TIMEOUT_MS } from "./bridgeConstants";

describe("bridgeDeadlineMs", () => {
  it("keeps the default deadline for non-worker requests", () => {
    expect(bridgeDeadlineMs("storage.get", { key: "k" })).toBe(DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS);
  });

  // bridge 必须比宿主晚到期：宿主业务超时后还有一次活性探测，插件才能看到
  // PLUGIN_WORKER_TIMEOUT / UNRESPONSIVE 而不是 bridge 自己的超时码。
  it("outlives the host deadline for worker.invoke", () => {
    expect(bridgeDeadlineMs("worker.invoke", { operation: "probe.echo" })).toBeGreaterThan(
      DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS,
    );
    expect(
      bridgeDeadlineMs("worker.invoke", { operation: "probe.slow", timeout_ms: 60_000 }),
    ).toBeGreaterThan(60_000);
    expect(
      bridgeDeadlineMs("worker.invoke", { operation: "probe.slow", timeout_ms: 10_000_000 }),
    ).toBeGreaterThan(MAX_PLUGIN_WORKER_TIMEOUT_MS);
    expect(
      bridgeDeadlineMs("worker.invoke", { operation: "probe.slow", timeout_ms: 10_000_000 }),
    ).toBeLessThan(MAX_PLUGIN_WORKER_TIMEOUT_MS + 10_000);
  });

  it("gives runtime operations the long agent deadline", () => {
    expect(bridgeDeadlineMs("worker.invoke", { operation: "runtime.chat" })).toBe(15 * 60_000);
  });
});

describe("workerRequestState", () => {
  it("maps host audit statuses onto the SDK state union", () => {
    expect(workerRequestState({ status: "started" }, false)).toBe("running");
    expect(workerRequestState({ status: "succeeded" }, false)).toBe("succeeded");
    expect(workerRequestState({ status: "failed" }, false)).toBe("failed");
    expect(workerRequestState({ status: "cancelled" }, false)).toBe("cancelled");
  });

  // 紧跟 invoke 的 status 查询会撞上宿主还没写 started 审计的窗口：那是 queued，
  // 不是 failed；完全陌生的 request_id 才是 unknown。
  it("distinguishes not-yet-audited from never-seen requests", () => {
    expect(workerRequestState(null, true)).toBe("queued");
    expect(workerRequestState(null, false)).toBe("unknown");
    expect(workerRequestState(undefined, false)).toBe("unknown");
    expect(workerRequestState({ status: "something-new" }, false)).toBe("unknown");
  });
});

describe("payloadTooLargeError", () => {
  // 提示以分块为主；Blob 旁路必须点明 Worker 要自己获授 storage.blob，否则插件会把
  // blob_id 交给没有授权的 Worker 再撞上权限错误。
  it("names the limit and points to chunked sending before blob storage", () => {
    const error = payloadTooLargeError(1024);
    expect(error.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PAYLOAD_TOO_LARGE);
    expect(error.details).toEqual({ limit_bytes: 1024 });
    expect(error.message).toContain("1024-byte limit");
    expect(error.message).toContain(PAYLOAD_TOO_LARGE_HINT);
    expect(PAYLOAD_TOO_LARGE_HINT).toMatch(/chunks.*sdk-reference\.md 3\.3.*storage\.blob/);
    expect(PAYLOAD_TOO_LARGE_HINT).toContain("the Worker reads in chunks with host.blob.read");
    expect(PAYLOAD_TOO_LARGE_HINT).toContain("declares and is granted storage.blob itself");
  });
});

describe("postBridgeError", () => {
  it("preserves structured quota details for plugin code", () => {
    const postMessage = vi.fn();
    const iframe = {
      contentWindow: { postMessage },
    } as unknown as HTMLIFrameElement;

    postBridgeError(iframe, { instance_id: "instance-1" }, "request-1", {
      code: "PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE",
      message: "too large",
      retryable: false,
      details: {
        key: "poster-assets",
        actualBytes: 70_000,
        limitBytes: 65_536,
      },
    });

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({
          code: "PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE",
          details: {
            key: "poster-assets",
            actualBytes: 70_000,
            limitBytes: 65_536,
          },
        }),
      }),
      "*",
    );
  });

  // 不带 code 的宿主异常（如壳页缺账号令牌）只能报成 INVALID_REQUEST，原始 message 必须进日志。
  it("logs the original message of an uncoded host error", () => {
    const postMessage = vi.fn();
    const iframe = { contentWindow: { postMessage } } as unknown as HTMLIFrameElement;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    postBridgeError(iframe, { instance_id: "instance-1" }, "request-2", new Error("SCOPE_GONE"));

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
          message: "SCOPE_GONE",
        }),
      }),
      "*",
    );
    expect(JSON.stringify(warn.mock.calls)).toContain("SCOPE_GONE");
    warn.mockRestore();
  });
});
