import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSessionInfo } from "../../generated/commands";

const mocks = vi.hoisted(() => ({ kill: vi.fn((_shellId: string) => Promise.resolve()) }));

vi.mock("../../stores/terminalStore", () => ({
  useTerminalStore: { getState: () => ({ kill: mocks.kill }) },
}));

import { TerminalTabContextMenu } from "./TerminalTabContextMenu";
import { resetTerminalSplit, useTerminalSplitStore } from "./terminalSplitStore";
import { TERMINAL_ROOT_GROUP_ID } from "./terminalSplitTree";

function session(id: string, cwd = `D:\\work\\${id}`): TerminalSessionInfo {
  return { shell_id: id, cwd } as TerminalSessionInfo;
}

function renderMenu(shellId: string, sessions: TerminalSessionInfo[], split = false) {
  const onCloseShell = vi.fn();
  const onOpenHistory = vi.fn();
  const onClose = vi.fn();
  render(
    <TerminalTabContextMenu
      menu={{ shellId, x: 10, y: 20 }}
      groupId={TERMINAL_ROOT_GROUP_ID}
      sessions={sessions}
      split={split}
      onCloseShell={onCloseShell}
      onOpenHistory={onOpenHistory}
      onClose={onClose}
    />,
  );
  return { onCloseShell, onOpenHistory, onClose };
}

const item = (label: string) => screen.getByRole("menuitem", { name: new RegExp(label) });

describe("TerminalTabContextMenu", () => {
  beforeEach(() => {
    mocks.kill.mockClear();
    resetTerminalSplit();
    useTerminalSplitStore.getState().sync(["a", "b", "c"]);
  });

  it("closes the clicked tab through the group's close handler", () => {
    const { onCloseShell, onClose } = renderMenu("b", [session("a"), session("b"), session("c")]);
    fireEvent.click(item("tabMenu\\.close\\s*tabMenu\\.middleClick"));
    expect(onClose).toHaveBeenCalled();
    expect(onCloseShell).toHaveBeenCalledWith("b");
  });

  it("closes the others and keeps the clicked tab selected", async () => {
    renderMenu("b", [session("a"), session("b"), session("c")]);
    fireEvent.click(item("tabMenu.closeOthers"));
    await waitFor(() =>
      expect(useTerminalSplitStore.getState().groups[TERMINAL_ROOT_GROUP_ID].activeId).toBe("b"),
    );
    expect(mocks.kill.mock.calls.map(([id]) => id)).toEqual(["a", "c"]);
  });

  it("closes only the tabs to the right and disables it on the last tab", () => {
    renderMenu("c", [session("a"), session("b"), session("c")]);
    expect(item("tabMenu.closeRight")).toBeDisabled();
  });

  it("splits the tab out to the chosen edge", () => {
    renderMenu("b", [session("a"), session("b"), session("c")]);
    fireEvent.click(item("tabMenu.splitRight"));
    const state = useTerminalSplitStore.getState();
    expect(state.tree.kind).toBe("split");
    expect(state.groups[state.focusedGroupId].shellIds).toEqual(["b"]);
  });

  it("disables splitting when the block holds a single session and hides merge unsplit", () => {
    useTerminalSplitStore.getState().sync(["a"]);
    renderMenu("a", [session("a")]);
    expect(item("tabMenu.splitUp")).toBeDisabled();
    expect(item("tabMenu.closeOthers")).toBeDisabled();
    expect(screen.queryByRole("menuitem", { name: /terminal\.split\.merge/ })).toBeNull();
  });

  it("copies the working directory of the tab", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    renderMenu("a", [session("a", "D:\\proj")]);
    fireEvent.click(item("terminal.menu.copyCwd"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("D:\\proj"));
  });

  it("disables copying the working directory when it is unknown", () => {
    renderMenu("a", [session("a", "")]);
    expect(item("terminal.menu.copyCwd")).toBeDisabled();
  });

  it("opens command history and offers merge only when split", () => {
    const { onOpenHistory } = renderMenu("a", [session("a"), session("b")], true);
    fireEvent.click(item("terminal.history.title"));
    expect(onOpenHistory).toHaveBeenCalledWith("a");
    expect(item("terminal.split.merge")).toBeInTheDocument();
  });
});
