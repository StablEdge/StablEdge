import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { useBrowserAgentActingStore } from "./browserAgentActingStore";

vi.mock("../platform/invoke", () => ({ invokeCmd: vi.fn() }));

const TAB = "tab-1";
const THREAD = "thread-1";

describe("browserAgentActingStore", () => {
  beforeEach(() => {
    useBrowserAgentActingStore.setState({ byTab: {} });
    vi.mocked(invokeCmd).mockReset();
  });

  it("started → step → ended 依次更新指示条状态", () => {
    const store = useBrowserAgentActingStore.getState();
    store.onStarted({ tab_id: TAB, thread_id: THREAD });
    expect(useBrowserAgentActingStore.getState().byTab[TAB]).toEqual({
      threadId: THREAD,
      step: null,
      active: true,
      endedReason: null,
    });

    store.onStep({ tab_id: TAB, thread_id: THREAD, step: "click" });
    expect(useBrowserAgentActingStore.getState().byTab[TAB]?.step).toBe("click");

    store.onEnded({ tab_id: TAB, thread_id: THREAD, reason: "took_over" });
    expect(useBrowserAgentActingStore.getState().byTab[TAB]).toEqual({
      threadId: THREAD,
      step: "click",
      active: false,
      endedReason: "took_over",
    });
  });

  it("未知结束原因按 error 处理", () => {
    useBrowserAgentActingStore
      .getState()
      .onEnded({ tab_id: TAB, thread_id: THREAD, reason: "weird" });
    expect(useBrowserAgentActingStore.getState().byTab[TAB]?.endedReason).toBe("error");
  });

  it("stop 调宿主命令并透传结果", async () => {
    vi.mocked(invokeCmd).mockResolvedValue(true as never);
    await expect(useBrowserAgentActingStore.getState().stop(TAB)).resolves.toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.BROWSER_TAB_AGENT_STOP, { tabId: TAB });
  });

  it("dismiss 移除该标签的指示条", () => {
    const store = useBrowserAgentActingStore.getState();
    store.onStarted({ tab_id: TAB, thread_id: THREAD });
    store.dismiss(TAB);
    expect(useBrowserAgentActingStore.getState().byTab[TAB]).toBeUndefined();
  });
});
