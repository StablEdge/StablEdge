import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const paneVisibility = { terminal: true };

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${Object.values(options).join(",")}` : key,
  }),
}));
// 点击聚焦会写「终端区可见」偏好，500ms 后经 invokeCommand 落盘，可能晚于本文件结束才触发。
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: vi.fn().mockResolvedValue([]),
  invokeCommand: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../features/chat-workspace/chatPaneVisibility", () => ({
  readChatPaneVisibility: () => ({
    file: true,
    conversation: true,
    editor: true,
    terminal: paneVisibility.terminal,
  }),
}));
vi.mock("./LiveTerminalView", () => ({
  LiveTerminalView: ({ shellId }: { shellId: string }) => (
    <div data-testid="peek-live">{shellId}</div>
  ),
}));
vi.mock("../../editor/terminalDisplay", () => ({
  terminalTabTitle: (session: { shell_id: string }) => `title-${session.shell_id}`,
}));

import { PREF_KEY_TERMINAL_PANEL_HIDDEN } from "../../Layout/layoutPrefs";
import { useTerminalStore } from "../../../stores/terminalStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { TerminalWaitCompact } from "./TerminalCompactCards";

type Sessions = ReturnType<typeof useTerminalStore.getState>["sessions"];

function seedSession(status: string) {
  useTerminalStore.setState({
    sessions: [{ shell_id: "sh-1", status }] as unknown as Sessions,
    activeShellId: null,
    refreshList: vi.fn().mockResolvedValue(undefined),
  });
}

const WAIT_INPUT = '{"action":"wait","shell_id":"sh-1","until":"command_done"}';

describe("TerminalWaitCompact opens the agent shell", () => {
  beforeEach(() => {
    paneVisibility.terminal = true;
    seedSession("running");
  });

  it("focuses the session in the terminal area when it is visible", () => {
    render(<TerminalWaitCompact input={WAIT_INPUT} status="running" toolCallId="w1" />);
    fireEvent.click(screen.getByTestId("compact-tool-call-card"));
    expect(useTerminalStore.getState().activeShellId).toBe("sh-1");
    expect(useUiPreferences.getState().values[PREF_KEY_TERMINAL_PANEL_HIDDEN]).toBe("0");
    expect(screen.queryByTestId("peek-live")).toBeNull();
  });

  it("opens a temporary read-only terminal when the terminal area is hidden", () => {
    paneVisibility.terminal = false;
    render(<TerminalWaitCompact input={WAIT_INPUT} status="running" toolCallId="w2" />);
    fireEvent.click(screen.getByTestId("compact-tool-call-card"));
    expect(screen.getByTestId("peek-live")).toHaveTextContent("sh-1");
    expect(screen.getByText("title-sh-1")).toBeInTheDocument();
    expect(useTerminalStore.getState().activeShellId).toBeNull();

    act(() => {
      fireEvent.click(screen.getByTestId("terminal-peek-open-pane"));
    });
    expect(screen.queryByTestId("peek-live")).toBeNull();
    expect(useTerminalStore.getState().activeShellId).toBe("sh-1");
  });

  it("is not clickable once the session has ended", () => {
    seedSession("exited");
    render(<TerminalWaitCompact input={WAIT_INPUT} status="success" toolCallId="w3" />);
    expect(screen.getByTestId("compact-tool-call-card")).toBeDisabled();
  });
});
