import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
const warn = vi.hoisted(() => vi.fn());
vi.mock("../../platform/log", () => ({ logger: { warn } }));

import { CMD } from "../../platform/commands";
import { closeAgentTerminalsOnTabClose } from "./agentTerminalCleanup";

beforeEach(() => {
  invokeCmd.mockReset();
  warn.mockReset();
});

describe("closeAgentTerminalsOnTabClose", () => {
  it("没有在途流时结束该对话的 Agent 终端", () => {
    invokeCmd.mockResolvedValue(1);
    closeAgentTerminalsOnTabClose("thread-a", false);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.TERMINAL_CLOSE_AGENT_THREAD, {
      threadId: "thread-a",
    });
  });

  it("有在途流时不动终端（流可能还在用）", () => {
    closeAgentTerminalsOnTabClose("thread-a", true);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("宿主调用失败只记日志、不向外抛", async () => {
    const failure = new Error("boom");
    invokeCmd.mockRejectedValue(failure);
    expect(() => closeAgentTerminalsOnTabClose("thread-a", false)).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.any(String), failure));
  });
});
