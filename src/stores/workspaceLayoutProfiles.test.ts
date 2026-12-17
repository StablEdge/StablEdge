import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT,
  PREF_KEY_CHAT_WORKSPACE_PROFILES,
} from "../components/Layout/layoutPrefs";
import { useUiPreferences } from "./uiPreferencesStore";
import {
  deleteCustomLayoutProfile,
  readCustomLayoutProfiles,
  upsertCustomLayoutProfile,
} from "./workspaceLayoutProfiles";
import { officialWorkspaceLayout } from "./workspaceLayoutPresets";
import { serializeWorkspaceLayout } from "./workspaceLayoutPrefs";

vi.mock("../platform/invoke", () => ({
  invokeCommand: vi.fn().mockResolvedValue(undefined),
  CommandError: { is: () => false },
}));

describe("custom layout profiles", () => {
  beforeEach(() => {
    useUiPreferences.setState({ loaded: true, values: {} });
  });

  it("saves multiple named profiles and overwrites the same name", () => {
    const office = officialWorkspaceLayout("office");
    const code = officialWorkspaceLayout("code");
    upsertCustomLayoutProfile({ name: "日常", root: office });
    upsertCustomLayoutProfile({ name: "联调", root: code });
    upsertCustomLayoutProfile({
      name: "日常",
      root: code,
      tabKindPane: { terminal: "pane-terminal" },
    });
    const profiles = readCustomLayoutProfiles(useUiPreferences.getState().values);
    expect(profiles.map((profile) => profile.name)).toEqual(["联调", "日常"]);
    expect(profiles.find((profile) => profile.name === "日常")?.tabKindPane).toEqual({});
  });

  it("记住三栏显隐，跟着布局一起存", () => {
    upsertCustomLayoutProfile({
      name: "只看代码",
      root: officialWorkspaceLayout("code"),
      panes: { hidden: { file: false, conversation: true, editor: false, terminal: false } },
    });
    const [profile] = readCustomLayoutProfiles(useUiPreferences.getState().values);
    expect(profile?.panes).toEqual({
      hidden: { file: false, conversation: true, editor: false, terminal: false },
    });
  });

  // 老预设没记过显隐，读出来必须是 undefined：应用时才好分辨「没记过」和「记着全显示」。
  it("老预设读不出显隐，而不是被补成默认值", () => {
    useUiPreferences.setState({
      loaded: true,
      values: {
        [PREF_KEY_CHAT_WORKSPACE_PROFILES]: JSON.stringify({
          version: 1,
          profiles: [
            {
              id: "legacy",
              name: "旧的",
              layoutJson: serializeWorkspaceLayout(officialWorkspaceLayout("office")),
              tabKindPane: {},
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      },
    });
    expect(readCustomLayoutProfiles(useUiPreferences.getState().values)[0]?.panes).toBeUndefined();
  });

  it("显隐标记残缺的预设当作没记过处理", () => {
    useUiPreferences.setState({
      loaded: true,
      values: {
        [PREF_KEY_CHAT_WORKSPACE_PROFILES]: JSON.stringify({
          version: 2,
          profiles: [
            {
              id: "broken",
              name: "缺一角",
              layoutJson: serializeWorkspaceLayout(officialWorkspaceLayout("office")),
              tabKindPane: {},
              panes: { hidden: { file: true, conversation: false } },
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      },
    });
    expect(readCustomLayoutProfiles(useUiPreferences.getState().values)[0]?.panes).toBeUndefined();
  });

  it("migrates the legacy single custom layout", () => {
    useUiPreferences.setState({
      loaded: true,
      values: {
        [PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT]: serializeWorkspaceLayout(
          officialWorkspaceLayout("office"),
        ),
      },
    });
    const profiles = readCustomLayoutProfiles(useUiPreferences.getState().values);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.name).toBe("Custom");
    expect(useUiPreferences.getState().values[PREF_KEY_CHAT_WORKSPACE_PROFILES]).toBeUndefined();
  });

  it("deletes a saved profile", () => {
    upsertCustomLayoutProfile({ name: "A", root: officialWorkspaceLayout("office") });
    const id = readCustomLayoutProfiles(useUiPreferences.getState().values)[0]?.id;
    expect(id).toBeTruthy();
    deleteCustomLayoutProfile(id!);
    expect(readCustomLayoutProfiles(useUiPreferences.getState().values)).toEqual([]);
  });
});
