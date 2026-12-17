import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { QUOTA_ERROR } from "../../platform/quotaErrorCodes";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));

import { QUOTA_LEDGER_BUSY_RETRY_DELAY_MS, startAgentStream } from "./startAgentStream";

/** 宿主 `SerializableError` 的形状；重试判定只看 `code`。 */
function hostError(code: string, retryable: boolean) {
  return { code, message: `${code}: fixture`, retryable };
}

const ledgerBusy = hostError(QUOTA_ERROR.QUOTA_LEDGER_BUSY, true);

function sendArgs(): unknown[] {
  return invokeCmdMock.mock.calls
    .filter(([command]) => command === CMD.AGENT_SEND_MESSAGE)
    .map(([, args]) => args as unknown);
}

function sendCalls(): number {
  return sendArgs().length;
}

const request = {
  message: "hi",
  thread_id: "thread-1",
  stream_id: "stream-1",
  model_key: "test-model",
};

describe("startAgentStream", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("takes a host credential before the stream is created", async () => {
    invokeCmdMock.mockResolvedValue(undefined);

    await startAgentStream(request);

    const order = invokeCmdMock.mock.calls.map(([command]) => command);
    expect(order).toEqual([CMD.CREDENTIAL_TOKEN_ENSURE, CMD.AGENT_SEND_MESSAGE]);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, { request });
  });

  it("never creates a stream when the host has no usable credential", async () => {
    // fail-closed：会话已经不可用时，用户应当立刻看到发送失败，而不是先看到一条流再
    // 收到流内 401。
    invokeCmdMock.mockImplementation(async (command: string) => {
      if (command === CMD.CREDENTIAL_TOKEN_ENSURE) throw new Error("session revoked");
      return undefined;
    });

    await expect(startAgentStream(request)).rejects.toThrow("session revoked");
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.anything());
  });

  describe("StablEdge Me（不经 DAB）", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it("skips the host credential precheck and sends directly (P-006)", async () => {
      // 个人版没有登录会话：去要凭据只会得到 CREDENTIAL_NOT_AUTHENTICATED，每条消息都发不出去。
      vi.resetModules();
      vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
      invokeCmdMock.mockImplementation(async (command: string) => {
        if (command === CMD.CREDENTIAL_TOKEN_ENSURE)
          throw new Error("no active credential session");
        return undefined;
      });
      const me = await import("./startAgentStream");

      await me.startAgentStream(request);

      expect(invokeCmdMock.mock.calls.map(([command]) => command)).toEqual([
        CMD.AGENT_SEND_MESSAGE,
      ]);
    });
  });

  describe("quota ledger busy", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("resends the same request once after the delay and succeeds", async () => {
      let sends = 0;
      invokeCmdMock.mockImplementation(async (command: string) => {
        if (command === CMD.AGENT_SEND_MESSAGE && sends++ === 0) throw ledgerBusy;
        return undefined;
      });

      const started = startAgentStream(request);
      await vi.advanceTimersByTimeAsync(QUOTA_LEDGER_BUSY_RETRY_DELAY_MS - 1);
      expect(sendCalls()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(started).resolves.toBeUndefined();

      expect(sendArgs()).toEqual([{ request }, { request }]);
    });

    it("retries only once and surfaces the second busy error", async () => {
      invokeCmdMock.mockImplementation(async (command: string) => {
        if (command === CMD.AGENT_SEND_MESSAGE) throw ledgerBusy;
        return undefined;
      });

      const started = startAgentStream(request);
      const settled = expect(started).rejects.toBe(ledgerBusy);
      await vi.advanceTimersByTimeAsync(QUOTA_LEDGER_BUSY_RETRY_DELAY_MS);
      await settled;
      expect(sendCalls()).toBe(2);
    });

    it("does not retry other host errors", async () => {
      const streamActive = hostError(ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE, false);
      invokeCmdMock.mockImplementation(async (command: string) => {
        if (command === CMD.AGENT_SEND_MESSAGE) throw streamActive;
        return undefined;
      });

      await expect(startAgentStream(request)).rejects.toBe(streamActive);
      expect(sendCalls()).toBe(1);
    });
  });
});
