import { describe, expect, it, vi } from "vitest";

const sent: string[] = [];

vi.mock("./focusRemoteStore", () => ({
  useFocusRemoteStore: {
    getState: () => ({
      byThread: { t1: {} },
      send: async (_key: string, text: string) => {
        sent.push(text);
        return true;
      },
    }),
  },
}));
vi.mock("../../stores/streamHandlers/streamNotifications", () => ({
  isFocusNoActionReply: () => false,
}));

const { relayFocusReply } = await import("./focusRemotePush");

describe("远端投送收到图表块时降级为表格", () => {
  it("轮次结论里的 ```stabledge-chart 换成 Markdown 表格", () => {
    const spec = '{"v":1,"type":"pie","columns":["k","n"],"rows":[["a",1]],"x":"k","y":"n"}';
    relayFocusReply("t1", `看图：\n\`\`\`stabledge-chart\n${spec}\n\`\`\`\n`);
    expect(sent).toEqual(["看图：\n| k | n |\n| --- | --- |\n| a | 1 |"]);
  });
});
