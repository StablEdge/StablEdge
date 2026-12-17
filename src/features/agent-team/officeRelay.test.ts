import { afterEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
const delivered = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("./officeEvents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./officeEvents")>()),
  relayedTexts: () => delivered.texts,
}));

import { useChatStore } from "../../stores/chatStore";
import { relayToLead, undelivered, useOfficeRelayStore } from "./officeRelay";

const THREAD = "office-1";

function streaming(on: boolean) {
  useChatStore.setState({
    streamingByThread: on ? { [THREAD]: { turnId: "a1", streamId: "s1" } } : {},
  });
}

const pending = () => useOfficeRelayStore.getState().pendingByThread[THREAD] ?? [];

describe("负责人忙的时候发言", () => {
  afterEach(() => {
    streaming(false);
    useOfficeRelayStore.setState({ pendingByThread: {} });
    delivered.texts = [];
    invokeCmd.mockReset();
  });

  it("已转给负责人的话按次数抵掉，排着的总是留下", () => {
    const item = (id: string, text: string, relayed: boolean) => ({ id, text, relayed, at: 0 });
    const items = [item("a", "同一句", true), item("b", "同一句", true), item("c", "排着", false)];
    expect(undelivered(items, ["同一句"]).map((entry) => entry.id)).toEqual(["b", "c"]);
  });

  it("负责人收下且在等待里看到了，这一轮结束后不再重发", async () => {
    streaming(true);
    invokeCmd.mockResolvedValue(true);
    const send = vi.fn();
    await relayToLead(THREAD, "只看今年的", send);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.TEAM_LEAD_MESSAGE, {
      threadId: THREAD,
      text: "只看今年的",
    });
    expect(pending()).toMatchObject([{ text: "只看今年的", relayed: true }]);

    delivered.texts = ["只看今年的"];
    streaming(false);
    expect(send).not.toHaveBeenCalled();
    expect(pending()).toEqual([]);
  });

  it("负责人收不下或没来得及看，这一轮结束后合成一条照常发出", async () => {
    streaming(true);
    invokeCmd.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const send = vi.fn();
    await relayToLead(THREAD, "第一句", send);
    await relayToLead(THREAD, "第二句", send);
    expect(pending().map((item) => item.relayed)).toEqual([false, true]);

    streaming(false);
    expect(send).toHaveBeenCalledExactlyOnceWith("第一句\n\n第二句");
    expect(pending()).toEqual([]);
  });

  it("这一轮在转交途中就结束了，立刻照常发出", async () => {
    streaming(true);
    invokeCmd.mockImplementation(() => {
      streaming(false);
      return Promise.reject(new Error("sidecar down"));
    });
    const send = vi.fn();
    await relayToLead(THREAD, "还在吗", send);
    expect(send).toHaveBeenCalledExactlyOnceWith("还在吗");
  });
});
