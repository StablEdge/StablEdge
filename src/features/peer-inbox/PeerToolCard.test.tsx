import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}(${Object.values(options).join(",")})` : key,
  }),
}));

import { useChatStore } from "../../stores/chatStore";
import {
  TOOL_STATUS_FAILED,
  TOOL_STATUS_RUNNING,
  TOOL_STATUS_SUCCESS,
} from "../../components/Chat/constants";
import { PeerToolCard } from "./PeerToolCard";
import { isPeerToolCall, summarizePeerTool } from "./peerToolLabel";

const SEND_INPUT = JSON.stringify({ action: "send", thread_id: "thread-b", body: "hi" });
const REPLY_INPUT = JSON.stringify({ action: "reply", message_id: "pm_1", body: "ok" });
const CREATE_INPUT = JSON.stringify({
  action: "create",
  title: "整理会议纪要",
  message: "把会议纪要整理成待办",
});
const CREATED = JSON.stringify({
  ok: true,
  thread_id: "thread-new",
  title: "整理会议纪要",
  message_id: "pm_10",
  chain_id: "c",
  status: "queued",
});
const OK = (to: string) =>
  JSON.stringify({ ok: true, message_id: "pm_9", chain_id: "c", to_thread_id: to, hop: 1 });
const FAIL = (code: string) =>
  JSON.stringify({ ok: false, error: { code, message: "x", retryable: false } });
const STEER_INPUT = JSON.stringify({
  action: "send",
  thread_id: "thread-b",
  message: "停一下",
  delivery: "steer",
});
const DELIVERED = (delivery: string, fallback?: string) =>
  JSON.stringify({
    ok: true,
    message_id: "pm_9",
    chain_id: "c",
    to_thread_id: "thread-b",
    hop: 0,
    delivery,
    ...(fallback ? { steer_fallback: fallback } : {}),
  });
/** 确认门拦下时的回执：工具没执行，结果是文本而不是 JSON。 */
const GATE = (code: string) => `Error: ${code}: Agent 新建对话被拒绝，任务没有转交出去。`;

describe("peerToolLabel", () => {
  it("recognizes only conversation send / reply / create", () => {
    expect(isPeerToolCall("conversation", SEND_INPUT)).toBe(true);
    expect(isPeerToolCall("conversation", REPLY_INPUT)).toBe(true);
    expect(isPeerToolCall("conversation", CREATE_INPUT)).toBe(true);
    expect(isPeerToolCall("conversation", JSON.stringify({ action: "search" }))).toBe(false);
    expect(isPeerToolCall("memory", SEND_INPUT)).toBe(false);
  });

  it("takes the created conversation from the result and the title from the input", () => {
    expect(summarizePeerTool(CREATE_INPUT)).toMatchObject({
      targetThreadId: "",
      title: "整理会议纪要",
    });
    expect(summarizePeerTool(CREATE_INPUT, CREATED)?.targetThreadId).toBe("thread-new");
  });

  it("takes the reply target from the result", () => {
    expect(summarizePeerTool(REPLY_INPUT)?.targetThreadId).toBe("");
    expect(summarizePeerTool(REPLY_INPUT, OK("thread-a"))?.targetThreadId).toBe("thread-a");
    expect(summarizePeerTool(SEND_INPUT)?.targetThreadId).toBe("thread-b");
  });

  it("reads error codes, flagging unknown ones", () => {
    // 宿主 / sidecar 返回的码都带 PEER_ 前缀（src-tauri/src/peer/types.rs::codes）。
    expect(summarizePeerTool(SEND_INPUT, FAIL("PEER_HOP_LIMIT"))).toMatchObject({
      errorCode: "PEER_HOP_LIMIT",
      knownError: "PEER_HOP_LIMIT",
    });
    expect(summarizePeerTool(SEND_INPUT, FAIL("PEER_GATEWAY_FAILED"))?.knownError).toBe(
      "PEER_GATEWAY_FAILED",
    );
    expect(summarizePeerTool(SEND_INPUT, FAIL("WEIRD"))).toMatchObject({
      errorCode: "WEIRD",
      knownError: null,
    });
    expect(summarizePeerTool(SEND_INPUT, OK("thread-b"))?.errorCode).toBeNull();
  });

  it("reads the steer result from the receipt only when a steer was requested", () => {
    expect(summarizePeerTool(STEER_INPUT, DELIVERED("steer"))?.steer).toBe("steered");
    const fallback = DELIVERED("queue", "PEER_STEER_NOT_RUNNING");
    expect(summarizePeerTool(STEER_INPUT, fallback)?.steer).toBe("queued");
    expect(summarizePeerTool(STEER_INPUT)?.steer).toBeNull();
    expect(summarizePeerTool(STEER_INPUT, FAIL("PEER_RATE_LIMITED"))?.steer).toBeNull();
    expect(summarizePeerTool(SEND_INPUT, DELIVERED("queue"))?.steer).toBeNull();
  });

  it("reads the code of a call stopped at the approval gate", () => {
    expect(summarizePeerTool(CREATE_INPUT, GATE("conversation_create_timeout"))).toMatchObject({
      errorCode: "conversation_create_timeout",
      knownError: "conversation_create_timeout",
    });
    // 通用拒绝文案不是 code：不硬抽。
    expect(summarizePeerTool(SEND_INPUT, "Error: 用户拒绝了这次调用")?.errorCode).toBeNull();
  });
});

describe("PeerToolCard", () => {
  beforeEach(() => {
    useChatStore.setState({
      threads: [
        { id: "thread-a", title: "甲", createdAt: 1, updatedAt: 1, cacheEpoch: 1 },
        { id: "thread-b", title: "乙", createdAt: 1, updatedAt: 1, cacheEpoch: 1 },
      ],
    });
  });

  const label = () => screen.getByTestId("peer-tool-card").textContent ?? "";

  it("titles a finished send with the live target name", () => {
    render(
      <PeerToolCard
        icon={null}
        input={SEND_INPUT}
        output={OK("thread-b")}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(label()).toContain("peer.tool.sent(乙)");
    expect(label()).not.toContain("peer.tool.withDelivery");
  });

  it.each([
    [DELIVERED("steer"), "peer.tool.steered"],
    [DELIVERED("queue", "PEER_STEER_NOT_RUNNING"), "peer.tool.steerFallback"],
  ])("notes how a steer request was actually delivered", (output, delivery) => {
    render(
      <PeerToolCard icon={null} input={STEER_INPUT} output={output} status={TOOL_STATUS_SUCCESS} />,
    );
    expect(label()).toContain(`peer.tool.withDelivery(peer.tool.sent(乙),${delivery})`);
  });

  it("titles a finished reply with the target from the result", () => {
    render(
      <PeerToolCard
        icon={null}
        input={REPLY_INPUT}
        output={OK("thread-a")}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(label()).toContain("peer.tool.replied(甲)");
  });

  it("shows a running reply before the target is known", () => {
    render(<PeerToolCard icon={null} input={REPLY_INPUT} status={TOOL_STATUS_RUNNING} />);
    expect(label()).toContain("peer.tool.replyingUnknown");
  });

  it("titles a created conversation with the title the model gave", () => {
    render(
      <PeerToolCard
        icon={null}
        input={CREATE_INPUT}
        output={CREATED}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(label()).toContain("peer.tool.created(整理会议纪要)");
  });

  it("shows a running create with its title", () => {
    render(<PeerToolCard icon={null} input={CREATE_INPUT} status={TOOL_STATUS_RUNNING} />);
    expect(label()).toContain("peer.tool.creating(整理会议纪要)");
  });

  it("explains a declined conversation create", () => {
    render(
      <PeerToolCard
        icon={null}
        input={CREATE_INPUT}
        output={GATE("conversation_create_declined")}
        status={TOOL_STATUS_FAILED}
      />,
    );
    expect(label()).toContain(
      "peer.tool.failedWithReason(peer.tool.createFailed(整理会议纪要),peer.error.conversation_create_declined)",
    );
  });

  it("explains an unattended create returned by the tool", () => {
    render(
      <PeerToolCard
        icon={null}
        input={CREATE_INPUT}
        output={FAIL("conversation_create_unattended")}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(label()).toContain("peer.error.conversation_create_unattended");
  });

  it("explains a failure with the error-code copy and marks it failed", () => {
    render(
      <PeerToolCard
        icon={null}
        input={SEND_INPUT}
        output={FAIL("PEER_THREAD_NOT_FOUND")}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(label()).toContain(
      "peer.tool.failedWithReason(peer.tool.sendFailed(乙),peer.error.PEER_THREAD_NOT_FOUND)",
    );
    const card = screen.getByTestId("peer-tool-card");
    expect(card.querySelector('[data-status-tone="bad"]')).not.toBeNull();
  });

  it("offers a jump when the conversation was created in another project", () => {
    const switchThread = vi.fn();
    useChatStore.setState({
      threads: [{ id: "thread-new", title: "整理会议纪要", createdAt: 1, updatedAt: 1 }],
      switchThread,
    } as never);
    const output = JSON.stringify({
      ...JSON.parse(CREATED),
      workspace_uuid: "ws-2",
      workspace_name: "报表",
      cross_project: true,
    });
    render(
      <PeerToolCard
        icon={null}
        input={CREATE_INPUT}
        output={output}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.getByText("peer.tool.createdInProject(报表)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "peer.tool.goToCreated" }));
    expect(switchThread).toHaveBeenCalledWith("thread-new", "peer-link");
  });

  it("names a global target and stays quiet for same-project creates", () => {
    const global = JSON.stringify({
      ...JSON.parse(CREATED),
      workspace_uuid: null,
      cross_project: true,
    });
    const { unmount } = render(
      <PeerToolCard
        icon={null}
        input={CREATE_INPUT}
        output={global}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.getByText("peer.tool.createdInGlobal")).toBeInTheDocument();
    unmount();
    render(
      <PeerToolCard
        icon={null}
        input={CREATE_INPUT}
        output={CREATED}
        status={TOOL_STATUS_SUCCESS}
      />,
    );
    expect(screen.queryByRole("button", { name: "peer.tool.goToCreated" })).toBeNull();
  });

  it("falls back to a generic copy for unknown codes", () => {
    render(
      <PeerToolCard
        icon={null}
        input={REPLY_INPUT}
        output={FAIL("WEIRD")}
        status={TOOL_STATUS_FAILED}
      />,
    );
    expect(label()).toContain(
      "peer.tool.failedWithReason(peer.tool.failed,peer.error.unknown(WEIRD))",
    );
  });
});
