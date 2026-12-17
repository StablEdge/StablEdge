/**
 * 侧栏面板的 `agent.trigger`：面板还在就交给统一入口（带面板自己的来源、权限和发送上下文），面板
 * 已经关掉就拒绝。旧的每分钟 3 次限频已按 Q459 接口契约 §3.6 取消，「连发不限频、正忙排队、不限
 * 4096 字」的用例在 agentLite/dispatchTrigger.test.ts。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { triggerAgentFromPlugin } from "./pluginAgentTrigger";
import type { PluginWorkspaceEntry } from "./pluginWorkspaceStore";

const agentLite = vi.hoisted(() => ({ run: vi.fn(), surface: vi.fn() }));
vi.mock("./agentLite", () => ({
  runAgentTrigger: agentLite.run,
  workspaceAgentSurface: agentLite.surface,
}));

const sessions = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ sessions: sessions.current }) },
}));

const LEAF = "plugin:demo.notes:main" as WorkspaceLeafId;
const ENTRY = { session: { instance_id: "inst-1" } } as unknown as PluginWorkspaceEntry;
const SURFACE = { origin: { instanceId: "inst-1" } };
const RESULT = { trigger_id: "run-1", thread_id: "thread-1", sent: true };

beforeEach(() => {
  vi.clearAllMocks();
  sessions.current = { [LEAF]: ENTRY };
  agentLite.surface.mockReturnValue(SURFACE);
  agentLite.run.mockResolvedValue(RESULT);
});

describe("triggerAgentFromPlugin", () => {
  it("面板还在：用这块面板的入口参数交给统一入口，参数原样带过去", async () => {
    const params = { message: "hi", capture_blob_id: "b", capture_provider_id: "p" };

    await expect(triggerAgentFromPlugin(LEAF, params)).resolves.toBe(RESULT);

    expect(agentLite.surface).toHaveBeenCalledExactlyOnceWith(LEAF, ENTRY);
    expect(agentLite.run).toHaveBeenCalledExactlyOnceWith(params, SURFACE);
  });

  it("连发不限频：同一块面板连着触发都交给统一入口", async () => {
    const legacyPerMinute = 3;

    for (let index = 0; index < legacyPerMinute * 2; index += 1) {
      await expect(triggerAgentFromPlugin(LEAF, { message: `m${index}` })).resolves.toBe(RESULT);
    }

    expect(agentLite.run).toHaveBeenCalledTimes(legacyPerMinute * 2);
  });

  it("面板已经关掉（迟到的请求）：拒绝，不交给统一入口", async () => {
    sessions.current = {};

    await expect(triggerAgentFromPlugin(LEAF, { message: "hi" })).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(agentLite.run).not.toHaveBeenCalled();
  });
});
