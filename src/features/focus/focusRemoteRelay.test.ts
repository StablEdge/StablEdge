import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../i18n", () => {
  const t = (key: string, options?: object) => `${key} ${JSON.stringify(options ?? {})}`;
  return { i18n: { t, getFixedT: () => t } };
});

import { useChatStore } from "../../stores/chatStore";
import { DEFAULT_REMOTE_CONFIG, type FocusRemoteConfig } from "./focusRemote";
import { relayFocusApproval, relayFocusReply } from "./focusRemotePush";
import { handleRemoteInbound, resetFocusRemoteRelay } from "./focusRemoteRelay";
import { useFocusRemoteStore } from "./focusRemoteStore";
import { DRAFT_FOCUS_KEY, useFocusStore } from "./focusStore";

const remote: FocusRemoteConfig = {
  ...DEFAULT_REMOTE_CONFIG,
  enabled: true,
  provider: "dingtalk",
  accountId: "ops-bot",
  peerId: "cid-1",
  peerLabel: "运维值班群",
  senders: [{ id: "u1", name: "李四" }],
};

const calls = (cmd: string) => invokeCmd.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a);
const sentTexts = () => calls(CMD.FOCUS_REMOTE_SEND).map((a) => (a as { text: string }).text);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const sendMessage = vi.fn(() => Promise.resolve());
const submitToolApproval = vi.fn(() => Promise.resolve());

function inbound(
  text: string,
  extra: Partial<{ attachments: number; sender_name: string | null }> = {},
) {
  handleRemoteInbound({
    thread_key: "t1",
    sender_id: "u1",
    sender_name: "李四",
    text,
    attachments: 0,
    ...extra,
  });
}

beforeEach(async () => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
  sendMessage.mockClear();
  submitToolApproval.mockClear();
  resetFocusRemoteRelay();
  useFocusRemoteStore.setState({ byThread: {} });
  useFocusStore.setState({
    configByThread: {},
    sessionByThread: { t1: { startedAt: Date.now(), watches: [], changes: [] } },
    errorByThread: {},
  });
  useChatStore.setState({
    streamingByThread: {},
    segmentsByThread: {},
    activeThreadId: "t1",
    sendMessage,
    submitToolApproval,
  } as never);
  await useFocusRemoteStore.getState().bindFor("t1", remote);
});

describe("focus remote store", () => {
  it("binds with the sender allowlist and skips relay that is off or incomplete", async () => {
    expect(calls(CMD.FOCUS_REMOTE_BIND)).toEqual([
      {
        threadKey: "t1",
        provider: "dingtalk",
        accountId: "ops-bot",
        peerId: "cid-1",
        senders: ["u1"],
      },
    ]);
    await useFocusRemoteStore.getState().bindFor("t2", { ...remote, enabled: false });
    await useFocusRemoteStore.getState().bindFor("t3", { ...remote, senders: [] });
    expect(calls(CMD.FOCUS_REMOTE_BIND)).toHaveLength(1);
  });

  it("rebinds a draft focus to the real thread on first send", async () => {
    await useFocusRemoteStore.getState().bindFor(DRAFT_FOCUS_KEY, { ...remote, peerId: "cid-2" });
    useFocusRemoteStore.getState().moveThread(DRAFT_FOCUS_KEY, "t9");
    await flush();
    expect(calls(CMD.FOCUS_REMOTE_UNBIND)).toEqual([{ threadKey: DRAFT_FOCUS_KEY }]);
    expect(calls(CMD.FOCUS_REMOTE_BIND).at(-1)).toMatchObject({ threadKey: "t9", peerId: "cid-2" });
    expect(Object.keys(useFocusRemoteStore.getState().byThread).sort()).toEqual(["t1", "t9"]);
  });

  it("redeems a confirmation code once and never after it expires", () => {
    const store = useFocusRemoteStore.getState();
    const code = store.issueConfirm("t1", "ap-1", "terminal", 1000);
    expect(store.redeem("t1", code, 2000)?.approvalId).toBe("ap-1");
    expect(useFocusRemoteStore.getState().redeem("t1", code, 2000)).toBeNull();
    const late = useFocusRemoteStore.getState().issueConfirm("t1", "ap-2", "terminal", 0);
    expect(useFocusRemoteStore.getState().redeem("t1", late, 5 * 60 * 1000 + 1)).toBeNull();
  });

  it("records a failed delivery instead of throwing", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("CHANNEL_SEND_REJECTED"));
    expect(await useFocusRemoteStore.getState().send("t1", "hi")).toBe(false);
    expect(useFocusRemoteStore.getState().byThread.t1?.sendError).toContain(
      "CHANNEL_SEND_REJECTED",
    );
  });
});

describe("focus remote relay", () => {
  it("turns a remote message into a focus round with its source", async () => {
    inbound("先别重启，看下磁盘", { attachments: 2 });
    await flush();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const content = (
      sendMessage.mock.calls[0] as unknown as [{ content: string; threadId: string }]
    )[0];
    expect(content.threadId).toBe("t1");
    expect(content.content).toContain("先别重启，看下磁盘");
    expect(content.content).toContain("李四");
    expect(sentTexts()).toEqual([]);
  });

  it("holds messages while the thread is answering and acknowledges them", async () => {
    useChatStore.setState({ streamingByThread: { t1: true } } as never);
    inbound("一");
    inbound("二");
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(sentTexts()).toHaveLength(2);
  });

  it("answers a confirmation code only for a card that is still pending", async () => {
    relayFocusApproval(
      "t1",
      { risk_level: "high", risk_reason: "关机 / 重启" },
      "ap-1",
      "terminal",
      {
        input: "sudo reboot",
      },
    );
    const prompt = sentTexts()[0]!;
    expect(prompt).toContain("sudo reboot");
    const code = prompt.match(/\d{4}/)![0];

    inbound(`!确认 ${code}`);
    expect(submitToolApproval).not.toHaveBeenCalled();

    const again = useFocusRemoteStore.getState().issueConfirm("t1", "ap-1", "terminal");
    useChatStore.setState({
      segmentsByThread: {
        t1: [{ segType: "tool_permission", metadata: { approvalId: "ap-1", status: "pending" } }],
      },
    } as never);
    inbound(`!拒绝 ${again}`);
    expect(submitToolApproval).toHaveBeenCalledWith("ap-1", false, "terminal", "once", "t1");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("only pushes confirmation prompts for high-risk cards", () => {
    relayFocusApproval("t1", {}, "ap-1", "file_write", {});
    expect(sentTexts()).toEqual([]);
  });

  it("pushes conclusions but not no-action replies", () => {
    relayFocusReply("t1", "无需处理。");
    relayFocusReply("t1", "已恢复，/api/orders 返回 200");
    relayFocusReply("t2", "别的对话");
    expect(sentTexts()).toEqual(["已恢复，/api/orders 返回 200"]);
  });

  it("ends focus on request after saying so", async () => {
    inbound("!结束专注");
    await flush();
    await flush();
    expect(sentTexts()).toHaveLength(1);
    expect(useFocusStore.getState().sessionByThread.t1).toBeUndefined();
    expect(calls(CMD.FOCUS_REMOTE_UNBIND)).toEqual([{ threadKey: "t1" }]);
  });

  it("ignores events for conversations this window did not bind", async () => {
    handleRemoteInbound({
      thread_key: "other",
      sender_id: "u1",
      sender_name: null,
      text: "hi",
      attachments: 0,
    });
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(sentTexts()).toEqual([]);
  });
});
