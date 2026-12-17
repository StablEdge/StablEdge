import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getChannelConfig: vi.fn(),
  models: [] as { key: string; label: string; displayName: string }[],
  options: [] as { name: string; tool: string; summary: string }[],
}));

vi.mock("../../../api/channel", () => ({ getChannelConfig: mocks.getChannelConfig }));
vi.mock("../../../stores/modelStore", () => ({
  useModelStore: { getState: () => ({ models: mocks.models }) },
}));
vi.mock("../../../stores/toolCatalogStore", () => ({
  useToolCatalogStore: { getState: () => ({ load: async () => {}, options: mocks.options }) },
}));

const { loadTaskBuilderResources } = await import("./taskBuilderResources");

describe("loadTaskBuilderResources", () => {
  beforeEach(() => {
    mocks.models = [
      { key: "auto", label: "Auto", displayName: "Auto" },
      { key: "opus", label: "opus", displayName: "Opus" },
    ];
    mocks.options = [{ name: "web_search", tool: "web", summary: "联网搜索" }];
  });

  it("lists real models, enabled remote accounts with their peers, and agent tools", async () => {
    mocks.getChannelConfig.mockResolvedValue({
      enabled: true,
      accounts: [
        {
          provider: "feishu",
          account_id: "bot-1",
          enabled: true,
          outbound_peer_allowlist: [{ peer_id: "oc_1", label: "我" }],
        },
        { provider: "telegram", account_id: "bot-2", enabled: false, outbound_peer_allowlist: [] },
        // 微信要对方先发消息才能回，任务主动投送用不了。
        {
          provider: "wechat",
          account_id: "bot-3",
          enabled: true,
          outbound_peer_allowlist: [{ peer_id: "u1" }],
        },
      ],
    });

    const resources = await loadTaskBuilderResources("opus");

    expect(resources.default_model_key).toBe("opus");
    expect(resources.models).toEqual([{ model_key: "opus", name: "Opus" }]);
    expect(resources.remote_targets).toEqual([
      { provider: "feishu", account_id: "bot-1", peers: [{ peer_id: "oc_1", label: "我" }] },
    ]);
    expect(resources.agent_tools).toEqual([{ name: "web_search", summary: "联网搜索" }]);
  });

  it("offers no remote targets while the access master switch is off", async () => {
    mocks.getChannelConfig.mockResolvedValue({
      enabled: false,
      accounts: [{ provider: "telegram", account_id: "bot-1", enabled: true }],
    });

    const resources = await loadTaskBuilderResources("opus");

    expect(resources.remote_targets).toEqual([]);
  });

  it("still returns the other resources when the channel config cannot be read", async () => {
    mocks.getChannelConfig.mockRejectedValue(new Error("offline"));

    const resources = await loadTaskBuilderResources("opus");

    expect(resources.remote_targets).toEqual([]);
    expect(resources.models).toHaveLength(1);
  });
});
