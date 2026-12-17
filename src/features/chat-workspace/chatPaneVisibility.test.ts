import { describe, expect, it } from "vitest";
import { hiddenFlagsFromPrefValues, resolveChatPaneVisibility } from "./chatPaneVisibility";
import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_FILE_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";
import { officialPaneHidden } from "../../stores/workspaceLayoutPresets";

describe("resolveChatPaneVisibility", () => {
  it("treats terminal as an independent visible pane", () => {
    expect(
      resolveChatPaneVisibility({
        file: true,
        conversation: true,
        editor: true,
        terminal: false,
      }),
    ).toEqual({ file: false, conversation: false, editor: false, terminal: true });
  });

  it("keeps conversation visible when all four panes are hidden", () => {
    expect(
      resolveChatPaneVisibility({
        file: true,
        conversation: true,
        editor: true,
        terminal: true,
      }).conversation,
    ).toBe(true);
  });
});

describe("hiddenFlagsFromPrefValues", () => {
  it("全新用户回落仅对话：只保留对话区", () => {
    expect(hiddenFlagsFromPrefValues({})).toEqual(officialPaneHidden("chat"));
    expect(hiddenFlagsFromPrefValues({})).toEqual({
      file: true,
      conversation: false,
      editor: true,
      terminal: true,
    });
  });

  it("已有布局树的老用户缺显隐键仍视为全部显示", () => {
    expect(
      hiddenFlagsFromPrefValues({
        [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: "{}",
      }),
    ).toEqual({ file: false, conversation: false, editor: false, terminal: false });
  });

  it("显式写入的隐藏标记优先于新用户缺省", () => {
    expect(
      hiddenFlagsFromPrefValues({
        [PREF_KEY_FILE_PANEL_HIDDEN]: "0",
      }),
    ).toEqual({ file: false, conversation: false, editor: false, terminal: false });
  });
});
