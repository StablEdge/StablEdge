import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: () => Promise.resolve(() => undefined),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { useModelStore } = await import("../../stores/modelStore");
const { CMD } = await import("../../platform/commands");
const { ensureIssueDelivery, resetIssueDeliverer } = await import("./issueDeliverer");

/** 任务新开的执行对话：宿主在认领里带回它记住的模型。 */
const THREAD = "thread-issue-new";
const CLAIM = {
  claimId: "ic-model",
  seq: 1,
  issueId: "iss-model",
  kind: "initial",
  content: "[StablEdge 任务派发 来源=本人派发的任务]\n修一下登录",
  retryAt: null,
};
const EMPTY = { claimId: null, seq: 0, issueId: "", kind: null, content: "", retryAt: null };

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

describe("issue deliverer · model chosen for a new thread", () => {
  const sendMessage = vi.fn();

  function seed(msgCount: number) {
    useChatStore.setState({
      threads: [{ id: THREAD, title: THREAD, createdAt: 1, updatedAt: 1, cacheEpoch: 1, msgCount }],
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      refreshThreadList: vi.fn(async () => undefined),
    });
    useModelStore.setState({
      selectedModelKey: "window-model",
      modelByThread: {},
      models: [
        { key: "window-model", label: "Window", displayName: "Window" },
        { key: "picked-model", label: "Picked", displayName: "Picked" },
      ],
    });
  }

  function claimOnce(threadModelKey: string | undefined) {
    let claimed = false;
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_DELIVERY_CLAIM) {
        if (claimed) return EMPTY;
        claimed = true;
        return threadModelKey === undefined ? CLAIM : { ...CLAIM, threadModelKey };
      }
      if (cmd === CMD.ISSUE_DELIVERY_PENDING) return [];
      return null;
    });
  }

  async function sentModelKey(): Promise<string | undefined> {
    ensureIssueDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    return sendMessage.mock.calls[0]?.[0]?.modelKey;
  }

  beforeEach(() => {
    invokeCmd.mockReset();
    sendMessage.mockReset();
    resetIssueDeliverer();
  });

  it("sends the first turn with the remembered model when this window offers it", async () => {
    seed(0);
    claimOnce("picked-model");
    expect(await sentModelKey()).toBe("picked-model");
    expect(useModelStore.getState().modelByThread[THREAD]).toBe("picked-model");
    // 后台采用不动用户的默认选择。
    expect(useModelStore.getState().selectedModelKey).toBe("window-model");
  });

  it("keeps the window default when nothing was remembered or it is unavailable", async () => {
    seed(0);
    claimOnce(undefined);
    expect(await sentModelKey()).toBe("window-model");
    resetIssueDeliverer();
    sendMessage.mockReset();
    seed(0);
    claimOnce("retired-model");
    expect(await sentModelKey()).toBe("window-model");
  });

  it("does not override a thread that has already run", async () => {
    seed(3);
    claimOnce("picked-model");
    expect(await sentModelKey()).toBe("window-model");
    expect(useModelStore.getState().modelByThread[THREAD]).toBeUndefined();
  });
});
