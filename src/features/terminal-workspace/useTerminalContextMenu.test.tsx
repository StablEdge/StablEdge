import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import type { Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminalContextMenu } from "./useTerminalContextMenu";

function fakeTerminal(selection = "") {
  return {
    hasSelection: vi.fn(() => selection.length > 0),
    getSelection: vi.fn(() => selection),
    paste: vi.fn(),
    selectAll: vi.fn(),
    clear: vi.fn(),
    focus: vi.fn(),
  };
}

function Host({ term }: { term: ReturnType<typeof fakeTerminal> | null }) {
  const termRef = useRef<Terminal | null>(term as unknown as Terminal | null);
  const { onContextMenu, menuElement } = useTerminalContextMenu(termRef);
  return (
    <>
      <div data-testid="host" onContextMenu={onContextMenu} />
      {menuElement}
    </>
  );
}

const item = (label: string) => screen.getByRole("menuitem", { name: new RegExp(label) });

describe("useTerminalContextMenu", () => {
  const clipboard = { readText: vi.fn(), writeText: vi.fn(() => Promise.resolve()) };

  beforeEach(() => {
    clipboard.readText.mockReset();
    clipboard.writeText.mockClear();
    Object.assign(navigator, { clipboard });
  });

  it("disables copy without a selection and copies the selection otherwise", async () => {
    const { unmount } = render(<Host term={fakeTerminal()} />);
    fireEvent.contextMenu(screen.getByTestId("host"), { clientX: 5, clientY: 6 });
    expect(item("terminal.menu.copy")).toBeDisabled();
    unmount();

    const term = fakeTerminal("hello");
    render(<Host term={term} />);
    fireEvent.contextMenu(screen.getByTestId("host"));
    fireEvent.click(item("terminal.menu.copy"));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith("hello"));
    expect(term.focus).toHaveBeenCalled();
    expect(screen.queryByTestId("terminal-context-menu")).toBeNull();
  });

  it("pastes through xterm so bracketed paste is honoured", async () => {
    clipboard.readText.mockResolvedValue("ls\npwd");
    const term = fakeTerminal();
    render(<Host term={term} />);
    fireEvent.contextMenu(screen.getByTestId("host"));
    fireEvent.click(item("terminal.menu.paste"));
    await waitFor(() => expect(term.paste).toHaveBeenCalledWith("ls\npwd"));
  });

  it("ignores an empty clipboard", async () => {
    clipboard.readText.mockResolvedValue("");
    const term = fakeTerminal();
    render(<Host term={term} />);
    fireEvent.contextMenu(screen.getByTestId("host"));
    fireEvent.click(item("terminal.menu.paste"));
    await waitFor(() => expect(term.focus).toHaveBeenCalled());
    expect(term.paste).not.toHaveBeenCalled();
  });

  it("selects all and clears the screen", () => {
    const term = fakeTerminal();
    render(<Host term={term} />);
    fireEvent.contextMenu(screen.getByTestId("host"));
    fireEvent.click(item("terminal.menu.selectAll"));
    expect(term.selectAll).toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByTestId("host"));
    fireEvent.click(item("terminal.menu.clear"));
    expect(term.clear).toHaveBeenCalled();
  });

  it("does not open before the terminal exists", () => {
    render(<Host term={null} />);
    fireEvent.contextMenu(screen.getByTestId("host"));
    expect(screen.queryByTestId("terminal-context-menu")).toBeNull();
  });
});
