/**
 * Agent 新建对话的思考强度：确认卡上选的强度记在对话自己身上（Host `thread.meta.reasoning_effort`），
 * 首信与之后各轮都按它发出 `reasoning_effort`，不改全局按模型的记忆，也不影响别的对话。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerMessageView } from "../../generated/commands";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { useModelStore, resolveThreadModelKey } = await import("../../stores/modelStore");
const { resolveThreadEffort } = await import("../../stores/threadEffort");
type ModelState = ReturnType<typeof useModelStore.getState>;
const threadEffort = (state: ModelState, threadId: string) =>
  resolveThreadEffort(state, threadId, resolveThreadModelKey(state, threadId));
const { CMD } = await import("../../platform/commands");
const { ensurePeerDelivery, resetPeerInboxForTests } = await import("./peerInboxDeliverer");

const THREAD = "thread-new";
const OTHER = "thread-other";
const MODEL = "anthropic/opus";
const EFFORTS = [
  { id: "low", display_name: "低" },
  { id: "medium", display_name: "中", is_default: true },
  { id: "high", display_name: "高" },
];

const message: PeerMessageView = {
  id: "pm_1",
  chain_id: "pm_1",
  from_thread_id: "thread-from",
  from_title: "发起",
  from_workspace_uuid: null,
  to_thread_id: THREAD,
  in_reply_to: null,
  hop: 0,
  body: "做事",
  created_at_ms: 1,
};

function claimOnce(effort: string | null) {
  let claimed = false;
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.PEER_INBOX_CLAIM) {
      if (claimed) return null;
      claimed = true;
      return {
        claim_id: "pc1",
        thread_id: THREAD,
        content: "<peer-message>…</peer-message>",
        messages: [message],
        thread_model_key: MODEL,
        thread_reasoning_effort: effort,
      };
    }
    if (cmd === CMD.PEER_INBOX_SETTLE) return 1;
    if (cmd === CMD.PEER_INBOX_PENDING) return [];
    return null;
  });
}

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

describe("peer inbox: effort chosen on the create card", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetPeerInboxForTests();
    useChatStore.setState({
      threads: [{ id: THREAD, title: "新对话", createdAt: 1, updatedAt: 1, msgCount: 0 }],
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      refreshThreadList: async () => undefined,
    });
    useModelStore.setState({
      models: [{ key: MODEL, label: "Opus", displayName: "Opus", thinkingEfforts: EFFORTS }],
      selectedModelKey: MODEL,
      modelByThread: { [OTHER]: MODEL },
      effortByModel: { [MODEL]: "low" },
      effortByThread: {},
    });
  });

  it("sends the first turn with the effort chosen on the card", async () => {
    claimOnce("high");
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);

    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      threadId: THREAD,
      modelKey: MODEL,
      reasoningEffort: "high",
    });
    const models = useModelStore.getState();
    // 记在新对话自己身上：之后各轮同样用它；全局按模型的记忆与别的对话不受影响。
    expect(models.effortByThread[THREAD]).toBe("high");
    expect(threadEffort(models, THREAD)).toBe("high");
    expect(models.effortByModel[MODEL]).toBe("low");
    expect(threadEffort(models, OTHER)).toBe("low");
  });

  it("keeps the old behaviour when the conversation remembers no effort", async () => {
    claimOnce(null);
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);

    expect(sendMessage.mock.calls[0][0]).toMatchObject({ reasoningEffort: "low" });
    expect(useModelStore.getState().effortByThread[THREAD]).toBeUndefined();
  });

  it("turns thinking on for the first turn even when the window default is off", async () => {
    useModelStore.setState({ enableThinking: false, thinkingByThread: {} });
    claimOnce("high");
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);

    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      enableThinking: true,
      reasoningEffort: "high",
    });
    // 只钉这条对话，全局默认仍是关。
    expect(useModelStore.getState().enableThinking).toBe(false);
  });

  it("falls back to the model's effort when the remembered one is not on its menu", async () => {
    claimOnce("ultra");
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);

    expect(sendMessage.mock.calls[0][0]).toMatchObject({ reasoningEffort: "low" });
  });

  it("does not override a conversation that already ran", async () => {
    useChatStore.setState({
      threads: [{ id: THREAD, title: "新对话", createdAt: 1, updatedAt: 1, msgCount: 2 }],
    });
    claimOnce("high");
    ensurePeerDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);

    expect(sendMessage.mock.calls[0][0]).toMatchObject({ reasoningEffort: "low" });
    expect(useModelStore.getState().effortByThread[THREAD]).toBeUndefined();
  });

  it("lets the user's own choice in the conversation win afterwards", () => {
    useModelStore.setState({ effortByThread: { [THREAD]: "high" } });
    useModelStore.getState().selectThreadModelEffort(THREAD, MODEL, "medium");

    const models = useModelStore.getState();
    expect(models.effortByThread[THREAD]).toBeUndefined();
    expect(threadEffort(models, THREAD)).toBe("medium");
  });
});
