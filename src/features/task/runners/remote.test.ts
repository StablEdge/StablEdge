import { describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import type { ExecContext } from "../../flow/engine/types";
import { execRemote } from "./remote";

vi.mock("../../../api/channel", () => ({
  sendChannelText: vi.fn(async () => undefined),
}));

vi.mock("../../../i18n/t", () => ({
  tTasks: (key: string) => key,
}));

import { sendChannelText } from "../../../api/channel";

function node(config: Record<string, unknown>): Node<WorkflowNodeData> {
  return {
    id: "remote_1",
    position: { x: 0, y: 0 },
    data: {
      nodeType: "remote",
      label: "remote",
      config,
      runStatus: "idle",
      progress: 0,
      passCount: 0,
    },
  } as Node<WorkflowNodeData>;
}

function ctx(): ExecContext {
  return {
    outputs: new Map(),
    cancelled: () => false,
    updateStatus: () => undefined,
    updateProgress: () => undefined,
    log: vi.fn(),
  };
}

describe("execRemote", () => {
  it("sends configured body to the selected peer", async () => {
    await execRemote(
      node({
        provider: "lark",
        accountId: "cli_x",
        peerId: "oc-1",
        body: "hello remote",
      }),
      {},
      ctx(),
    );
    expect(sendChannelText).toHaveBeenCalledWith("lark", "cli_x", "oc-1", "hello remote");
  });

  it("falls back to the input port when body is empty", async () => {
    await execRemote(
      node({ provider: "wechat", accountId: "bot", peerId: "peer-1", body: "" }),
      { input: "from upstream" },
      ctx(),
    );
    expect(sendChannelText).toHaveBeenCalledWith("wechat", "bot", "peer-1", "from upstream");
  });

  it("resolves upstream references in the body", async () => {
    const context = ctx();
    context.outputs.set("agent_1", { summary: "今日摘要" });
    await execRemote(
      node({
        provider: "wechat",
        accountId: "bot",
        peerId: "peer-1",
        body: "结果：{{agent_1.summary}}",
      }),
      {},
      context,
    );
    expect(sendChannelText).toHaveBeenCalledWith("wechat", "bot", "peer-1", "结果：今日摘要");
  });

  it("rejects a node that has no destination", async () => {
    await expect(execRemote(node({}), { input: "hi" }, ctx())).rejects.toThrow(
      "runner.remoteNotConfigured",
    );
  });
});
