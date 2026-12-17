import { beforeEach, describe, expect, it } from "vitest";
import { useChatStore } from "../../stores/chatStore";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { bindingsForThread, withPluginBindings } from "./agentBindings";
import { DRAFT_ACTIVATION_KEY, usePluginActivationStore } from "./pluginActivationStore";
import { usePluginWorkspaceStore, type PluginWorkspaceEntry } from "./pluginWorkspaceStore";

const LEAF = "plugin:canvas:main" as WorkspaceLeafId;

function entry(): PluginWorkspaceEntry {
  return {
    session: { instance_id: "instance-canvas", plugin_id: "canvas", workspace_id: "main" },
    definition: { pluginVersion: "1.0.0", agentIntegration: {} },
    titleOverride: null,
    dirty: false,
    snapshotVersion: 2,
  } as unknown as PluginWorkspaceEntry;
}

describe("agentBindings", () => {
  beforeEach(() => {
    usePluginActivationStore.setState({ surfaceAnchors: {}, activatedByThread: {} });
    usePluginWorkspaceStore.setState({
      sessions: { [LEAF]: entry() },
      focusedLeafId: LEAF,
      bindingDisabled: {},
    });
    useChatStore.setState({ activeThreadId: "t1" });
  });

  it("一个对话打开的插件只随该对话的消息签发", () => {
    usePluginActivationStore.getState().anchorSurface(LEAF, "t1");
    expect(bindingsForThread("t1").map((b) => b.instance_id)).toEqual(["instance-canvas"]);
    expect(bindingsForThread("t2")).toEqual([]);
    expect(withPluginBindings({ threadId: "t2", content: "hi" })).not.toHaveProperty(
      "pluginBindings",
    );
  });

  it("没指定对话时按当前活动对话判断，草稿锚点只给草稿", () => {
    usePluginActivationStore.getState().anchorSurface(LEAF, DRAFT_ACTIVATION_KEY);
    expect(bindingsForThread(undefined)).toEqual([]);
    useChatStore.setState({ activeThreadId: null });
    expect(bindingsForThread(undefined)).toHaveLength(1);
  });

  it("没有锚点的插件块（恢复出来、从未在对话里打开）哪个对话都不签", () => {
    expect(bindingsForThread("t1")).toEqual([]);
  });
});
