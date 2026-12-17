import { describe, expect, it } from "vitest";
import type { ConnectorAccountConfig } from "../../generated/commands";
import type { ChatModel } from "../../stores/modelStore";
import { delistedSignature, findDelistedModels } from "./delistedModels";

const models = [{ key: "deepseek-flash" }, { key: "qwen-max" }] as ChatModel[];

const account = (id: string, modelKey?: string): ConnectorAccountConfig =>
  ({
    provider: "lark",
    account_id: id,
    enabled: true,
    outbound_peer_allowlist: [],
    model_key: modelKey,
  }) as ConnectorAccountConfig;

describe("findDelistedModels", () => {
  it("只挑出目录里已经没有的角色模型和连接模型", () => {
    const delisted = findDelistedModels(
      models,
      { agent: "deepseek-flash", planner: "gpt-retired" },
      [account("ok", "qwen-max"), account("stale", "old-model")],
    );

    expect(delisted.roles).toEqual([{ slot: "planner", modelKey: "gpt-retired" }]);
    expect(delisted.connections).toEqual([
      { provider: "lark", accountId: "stale", modelKey: "old-model" },
    ]);
  });

  it("没设模型和 auto 不算下架", () => {
    // 老连接没设模型由卡片上的红字提示负责；这里再弹窗就是同一件事说两遍。
    const delisted = findDelistedModels(models, { agent: "auto", critic: "" }, [account("legacy")]);

    expect(delisted).toEqual({ roles: [], connections: [] });
    expect(delistedSignature(delisted)).toBe("");
  });

  it("签名与顺序无关，组合一变就不同", () => {
    const a = findDelistedModels(models, { planner: "x", critic: "y" }, []);
    const b = findDelistedModels(models, { critic: "y", planner: "x" }, []);
    const c = findDelistedModels(models, { planner: "x" }, []);

    expect(delistedSignature(a)).toBe(delistedSignature(b));
    expect(delistedSignature(a)).not.toBe(delistedSignature(c));
  });
});
