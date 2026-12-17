import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  noteWorkerPhase,
  noteWorkerSpawned,
  resetSessionLiveForTests,
} from "../features/subagent-dialog/sessionLive";
import { subagentDialogMode } from "../features/subagent-dialog/subagentDialog";
import { useChatStore } from "./chatStore";
import { openSubAgentTab } from "./subAgentTabActions";

vi.mock("../platform/invoke", () => ({
  invokeCmd: vi.fn(() => Promise.resolve(undefined)),
  invokeCommand: vi.fn(() => Promise.resolve(undefined)),
  CommandError: { is: () => false },
}));

describe("openSubAgentTab", () => {
  beforeEach(() => {
    useChatStore.setState({
      threads: [
        {
          id: "parent",
          title: "Parent",
          createdAt: 1,
          updatedAt: 1,
          cacheEpoch: 1,
          workspaceUuid: "ws-1",
        },
      ],
      activeThreadId: "parent",
      openTabIds: ["parent"],
      subagentTabs: {},
      segmentsByThread: { parent: [], "subagent-instance-stable": [] },
    });
    resetSessionLiveForTests();
  });

  /** 卡片上落库的 phase 可能早已过时：回填只认本次运行收到过的帧。 */
  const card = {
    id: "w-live",
    parentThreadId: "parent",
    steerable: true,
    phase: "running" as const,
  };
  const tab = () => useChatStore.getState().subagentTabs["subagent-w-live"];
  const base = {
    threadId: "subagent-w-live",
    parentThreadId: "parent",
    workspaceUuid: null,
    title: "t",
    workerId: "w-live",
  };

  it("backfills the phase of a worker seen running in this session so the user can steer", () => {
    noteWorkerSpawned("w-live");
    openSubAgentTab("w-live", "调研", card);
    expect(tab()).toMatchObject({ workerId: "w-live", phase: "running", steerable: true });
    expect(subagentDialogMode(tab())).toBe("steer");
  });

  it("backfills waiting and idle, and an existing tab without phase too", () => {
    noteWorkerSpawned("w-live");
    noteWorkerPhase("w-live", "waiting");
    useChatStore.setState({ subagentTabs: { "subagent-w-live": base } });
    openSubAgentTab("w-live", "调研", card);
    expect(tab().phase).toBe("waiting");
    noteWorkerPhase("w-live", "ended");
    noteWorkerPhase("w-live", "idle");
    noteWorkerPhase("w-live", "ended"); // 重复的 done 不把可续聊的实例降级
    useChatStore.setState({ subagentTabs: {} });
    openSubAgentTab("w-live", "调研", card);
    expect(tab().phase).toBe("idle");
  });

  it("never trusts the persisted card phase for workers not seen this session", () => {
    openSubAgentTab("w-live", "调研", card);
    expect(tab().phase).toBeUndefined();
    expect(subagentDialogMode(tab())).toBeNull();
    noteWorkerSpawned("w-live");
    noteWorkerPhase("w-live", "ended");
    useChatStore.setState({ subagentTabs: {} });
    openSubAgentTab("w-live", "调研", card);
    expect(tab().phase).toBeUndefined();
  });

  it("keeps the phase written by worker frames over the session record", () => {
    noteWorkerSpawned("w-live");
    useChatStore.setState({ subagentTabs: { "subagent-w-live": { ...base, phase: "ended" } } });
    openSubAgentTab("w-live", "调研", card);
    expect(tab().phase).toBe("ended");
  });

  it("opens a stable hidden thread in conversation tabs", () => {
    openSubAgentTab("run-1", "Writer", {
      instanceId: "writer",
      instanceThreadId: "subagent-instance-stable",
      parentThreadId: "parent",
      capability: "operable",
    });

    const state = useChatStore.getState();
    expect(state.activeThreadId).toBe("subagent-instance-stable");
    expect(state.openTabIds).toContain("subagent-instance-stable");
    expect(state.subagentTabs["subagent-instance-stable"]).toMatchObject({
      instanceId: "writer",
      parentThreadId: "parent",
      workspaceUuid: "ws-1",
      title: "Writer",
      capability: "operable",
    });
  });
  it("reuses the same conversation tab and truncates its title", () => {
    openSubAgentTab("w-1", "调研任务");
    openSubAgentTab("w-1", "超长标题".repeat(20));
    const state = useChatStore.getState();
    expect(state.openTabIds.filter((id) => id === "subagent-w-1")).toHaveLength(1);
    expect(state.subagentTabs["subagent-w-1"].title.length).toBeLessThanOrEqual(24);
  });
});
