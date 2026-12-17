/**
 * 办公室对话的删除不连带删子代理 / 成员对话（Q-286-6）：建办公室绑定失败时的回滚、删办公室，
 * 发给宿主的 THREAD_DELETE 都只带 id 和 scopeToken，不带 cascadeSubagents。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope",
}));

import { useChatStore } from "../../stores/chatStore";
import { createOffice, deleteOffice } from "./officeStore";
import type { Team } from "./types";

const deleteArgs = () =>
  invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_DELETE).map(([, args]) => args);

beforeEach(() => {
  invokeCmd.mockReset();
  useChatStore.setState({ streamingByThread: {} });
});

describe("办公室对话删除不连带子代理对话", () => {
  it("绑定团队失败时回滚刚建的对话", async () => {
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.THREAD_CREATE) return { title: "办公室", updated_at: 1 };
      if (cmd === CMD.TEAM_CONVERSATION_BIND) throw new Error("bind failed");
      return undefined;
    });

    await expect(createOffice({ id: "team-1" } as Team, "办公室", null)).rejects.toThrow(
      "bind failed",
    );

    const created = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.THREAD_CREATE)?.[1] as {
      id: string;
    };
    expect(deleteArgs()).toEqual([{ id: created.id, scopeToken: "scope" }]);
    expect(deleteArgs()[0]).not.toHaveProperty("cascadeSubagents");
  });

  it("删办公室", async () => {
    invokeCmd.mockResolvedValue(undefined);

    await expect(deleteOffice("office-1")).resolves.toBe(true);

    expect(deleteArgs()).toEqual([{ id: "office-1", scopeToken: "scope" }]);
    expect(deleteArgs()[0]).not.toHaveProperty("cascadeSubagents");
  });
});
