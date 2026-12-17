import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentTabMeta } from "../../entities/chat/types";
import type { ChatState } from "../../stores/chatState";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../background-subagents/terminalBackground", () => ({
  notifyTerminalBackgroundStart: vi.fn(),
}));

const { SUBAGENT_DIALOG_SEND_FAILED, isPlainTextSend, sendToSubagent, subagentDialogMode } =
  await import("./subagentDialog");

const BASE: SubagentTabMeta = {
  threadId: "subagent-w1",
  parentThreadId: "parent",
  workspaceUuid: null,
  title: "调研",
  workerId: "w1",
};

function store(meta: SubagentTabMeta) {
  let state = { subagentTabs: { [meta.threadId]: meta } } as unknown as ChatState;
  const set = (fn: (s: ChatState) => Partial<ChatState>) => {
    state = { ...state, ...fn(state) };
  };
  return { set, get: () => state.subagentTabs[meta.threadId] };
}

describe("subagentDialogMode", () => {
  it("运行中可插话时走 steer，空闲且允许用户对话时走 message", () => {
    expect(subagentDialogMode({ ...BASE, phase: "running", steerable: true })).toBe("steer");
    expect(subagentDialogMode({ ...BASE, phase: "waiting", steerable: true })).toBe("steer");
    expect(subagentDialogMode({ ...BASE, phase: "idle", interactive: true })).toBe("message");
  });

  it("不可插话、已结束、没有状态（Team 成员线程 / 重启后）时只读", () => {
    expect(subagentDialogMode({ ...BASE, phase: "running", steerable: false })).toBeNull();
    expect(subagentDialogMode({ ...BASE, phase: "idle", interactive: false })).toBeNull();
    expect(subagentDialogMode({ ...BASE, phase: "ended", steerable: true })).toBeNull();
    expect(subagentDialogMode({ ...BASE, workerId: undefined, phase: "running" })).toBeNull();
    expect(subagentDialogMode(undefined)).toBeNull();
    const team = { ...BASE, threadId: "subagent-team-abc", phase: "running" as const };
    expect(subagentDialogMode({ ...team, steerable: true })).toBeNull();
  });

  it("只转发用户发的纯文字消息", () => {
    expect(isPlainTextSend({ content: "x", explicitSkills: [], pluginBindings: [] })).toBe(true);
    expect(isPlainTextSend({ content: "", compactOnly: true })).toBe(false);
    expect(isPlainTextSend({ content: "x", resume: true })).toBe(false);
    expect(isPlainTextSend({ content: "x", mentionUsers: ["a"] })).toBe(false);
    expect(
      isPlainTextSend({ content: "x", explicitCapabilities: [{ kind: "cli", target: "gh" }] }),
    ).toBe(false);
  });
});

describe("sendToSubagent", () => {
  beforeEach(() => invokeCmd.mockReset());

  it("按状态调用对应命令，成功时清掉上次的错误", async () => {
    const meta = { ...BASE, phase: "idle" as const, interactive: true, dialogError: "x" };
    const s = store(meta);
    invokeCmd.mockResolvedValue({ ok: true });
    await expect(sendToSubagent(meta, "继续", s.set)).resolves.toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_WORKERS_MESSAGE, {
      threadId: "parent",
      workerId: "w1",
      message: "继续",
    });
    expect(s.get().dialogError).toBeUndefined();
    // 续聊已取走实例：新 worker 的 spawned 回来前按运行中、不接受插话。
    expect(s.get().phase).toBe("running");
    expect(subagentDialogMode(s.get())).toBeNull();
  });

  it("sidecar 拒绝时记下错误码；宿主失败时记 send_failed", async () => {
    const meta = { ...BASE, phase: "running" as const, steerable: true };
    const s = store(meta);
    invokeCmd.mockResolvedValueOnce({ error: { code: "not_running" } });
    await expect(sendToSubagent(meta, "补充", s.set)).resolves.toBe(false);
    expect(invokeCmd.mock.calls[0][0]).toBe(CMD.AGENT_WORKERS_STEER);
    expect(s.get().dialogError).toBe("not_running");
    invokeCmd.mockRejectedValueOnce(new Error("down"));
    await expect(sendToSubagent(meta, "补充", s.set)).resolves.toBe(false);
    expect(s.get().dialogError).toBe(SUBAGENT_DIALOG_SEND_FAILED);
  });

  it("只读状态下不发", async () => {
    const meta = { ...BASE, phase: "ended" as const };
    await expect(sendToSubagent(meta, "x", store(meta).set)).resolves.toBe(false);
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
