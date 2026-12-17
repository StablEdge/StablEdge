import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  collectLeafIds,
  makeWorkspaceLeaf,
  pluginLeafId,
  type WorkspaceNode,
} from "../../stores/workspaceLayoutTree";
import { usePluginWorkspaceStore } from "../plugin-workspace/pluginWorkspaceStore";
import { applyWorkspaceLayoutSnapshot } from "./applyWorkspaceLayoutSnapshot";

vi.mock("../../platform/invoke", () => ({
  invokeCommand: vi.fn().mockResolvedValue(undefined),
  CommandError: { is: () => false },
}));

const NOTES = pluginLeafId("notes", "main");
const CHARTS = pluginLeafId("charts", "main");

function conversationBesides(leafId: string): WorkspaceNode {
  return {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    ratio: 0.5,
    children: [makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION), makeWorkspaceLeaf(leafId)],
  };
}

/** 只给出这段逻辑读到的字段：leafId 是身份，close 只关心 instance_id。 */
function fakeSession(leafId: string) {
  return {
    session: { instance_id: `instance-${leafId}` },
    definition: {},
    titleOverride: null,
    dirty: false,
    snapshotVersion: null,
  } as unknown as ReturnType<typeof usePluginWorkspaceStore.getState>["sessions"][string];
}

describe("applyWorkspaceLayoutSnapshot", () => {
  let closed: string[];

  beforeEach(() => {
    closed = [];
    useUiPreferences.setState({ loaded: true, values: {} });
    useWorkspaceLayoutStore.setState({
      root: makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION),
      editorPaneIds: [],
      pluginLeafIds: [],
    });
    usePluginWorkspaceStore.setState({
      sessions: { [NOTES]: fakeSession(NOTES), [CHARTS]: fakeSession(CHARTS) },
      close: async (leafId: string) => {
        closed.push(leafId);
      },
    });
  });

  it("把预设里记着的插件块留在树上", () => {
    applyWorkspaceLayoutSnapshot(conversationBesides(NOTES));

    expect(collectLeafIds(useWorkspaceLayoutStore.getState().root)).toContain(NOTES);
    expect(useWorkspaceLayoutStore.getState().pluginLeafIds).toEqual([NOTES]);
  });

  // 换掉的插件块不能只从树上消失：宿主那边的实例得跟着释放。
  it("关掉这套预设里没有的插件块", () => {
    applyWorkspaceLayoutSnapshot(conversationBesides(NOTES));

    expect(closed).toEqual([CHARTS]);
  });

  it("按预设还原三栏显隐", () => {
    applyWorkspaceLayoutSnapshot(
      makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION),
      {},
      { hidden: { file: true, conversation: false, editor: true, terminal: false } },
    );

    const { values } = useUiPreferences.getState();
    expect(values[PREF_KEY_FILE_PANEL_HIDDEN]).toBe("1");
    expect(values[PREF_KEY_CONVERSATION_HIDDEN]).toBe("0");
    expect(values[PREF_KEY_EDITOR_PANEL_HIDDEN]).toBe("1");
  });

  it("老预设没记显隐时不动用户当前的设置", () => {
    useUiPreferences.setState({ loaded: true, values: { [PREF_KEY_FILE_PANEL_HIDDEN]: "1" } });

    applyWorkspaceLayoutSnapshot(makeWorkspaceLeaf(WORKSPACE_PANE_KIND.CONVERSATION));

    expect(useUiPreferences.getState().values[PREF_KEY_FILE_PANEL_HIDDEN]).toBe("1");
    expect(useUiPreferences.getState().values[PREF_KEY_EDITOR_PANEL_HIDDEN]).toBeUndefined();
  });
});
