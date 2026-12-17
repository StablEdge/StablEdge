import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../platform/invoke", () => ({
  invokeCommand: vi.fn(() => Promise.resolve()),
  CommandError: class extends Error {},
}));

import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { hideChatPane, readChatPaneHiddenFlags } from "./chatPaneVisibility";
import { PaneHideButton } from "./PaneHideButton";

function seedHidden(flags: {
  file: boolean;
  conversation: boolean;
  editor: boolean;
  terminal: boolean;
}) {
  useUiPreferences.setState({
    loaded: true,
    values: {
      [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: "{}",
      [PREF_KEY_FILE_PANEL_HIDDEN]: flags.file ? "1" : "0",
      [PREF_KEY_CONVERSATION_HIDDEN]: flags.conversation ? "1" : "0",
      [PREF_KEY_EDITOR_PANEL_HIDDEN]: flags.editor ? "1" : "0",
      [PREF_KEY_TERMINAL_PANEL_HIDDEN]: flags.terminal ? "1" : "0",
    },
  });
}

describe("hideChatPane", () => {
  beforeEach(() =>
    seedHidden({ file: false, conversation: false, editor: false, terminal: false }),
  );

  it("写入与布局下拉相同的隐藏标记", () => {
    expect(hideChatPane("terminal")).toBe(true);
    expect(readChatPaneHiddenFlags().terminal).toBe(true);
    expect(readChatPaneHiddenFlags().file).toBe(false);
  });

  it("已隐藏时不重复写入", () => {
    seedHidden({ file: true, conversation: false, editor: false, terminal: false });
    expect(hideChatPane("file")).toBe(false);
  });

  it("最后一个可见板块不能被收起", () => {
    seedHidden({ file: true, conversation: true, editor: false, terminal: true });
    expect(hideChatPane("editor")).toBe(false);
    expect(readChatPaneHiddenFlags().editor).toBe(false);
  });
});

describe("PaneHideButton", () => {
  beforeEach(() =>
    seedHidden({ file: false, conversation: false, editor: false, terminal: false }),
  );

  it("点击 X 收起对应板块", async () => {
    render(<PaneHideButton pane="file" />);
    const button = screen.getByTestId("pane-hide-file");
    expect(button).toHaveAttribute("aria-label", "layoutEditor.hidePane");
    await userEvent.click(button);
    expect(readChatPaneHiddenFlags().file).toBe(true);
  });

  it("板块是唯一可见的一栏时不渲染", () => {
    seedHidden({ file: true, conversation: true, editor: true, terminal: false });
    render(<PaneHideButton pane="terminal" />);
    expect(screen.queryByTestId("pane-hide-terminal")).toBeNull();
  });
});
