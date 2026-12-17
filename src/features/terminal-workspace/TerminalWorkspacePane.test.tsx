import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminalStore } from "../../stores/terminalStore";
import { TerminalWorkspacePane } from "./TerminalWorkspacePane";
import { resetTerminalSplit } from "./terminalSplitStore";

vi.mock("../../components/editor/TerminalTabBody", () => ({
  TerminalTabBody: ({ shellId, active }: { shellId: string; active: boolean }) => (
    <div data-testid={`terminal-${shellId}`} data-active={active} />
  ),
}));

vi.mock("./NewTerminalMenu", () => ({
  NewTerminalMenu: ({ onCreate }: { onCreate: () => void }) => (
    <button type="button" onClick={onCreate}>
      create-terminal
    </button>
  ),
}));

describe("TerminalWorkspacePane", () => {
  const refreshList = vi.fn().mockResolvedValue(undefined);
  const createUserTerminal = vi.fn().mockResolvedValue(null);
  const kill = vi.fn().mockResolvedValue(undefined);
  const setActive = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    resetTerminalSplit();
    useTerminalStore.setState({
      sessions: [
        {
          shell_id: "shell-one",
          owner: "user",
          kind: "local",
          shell: "power_shell",
          status: "running",
          command: "",
          cwd: "D:\\workspace",
          created_at_ms: 1,
          exit_code: null,
          process_id: 10,
          log_path: "terminal.log",
        },
      ],
      activeShellId: "shell-one",
      refreshList,
      createUserTerminal,
      kill,
      setActive,
    } as never);
  });

  it("renders terminal sessions independently and owns their lifecycle actions", () => {
    render(<TerminalWorkspacePane />);

    expect(screen.getByTestId("terminal-shell-one")).toHaveAttribute("data-active", "true");
    // P-046 起悬停提示前面加了「创建方 ·」，只按目录结尾找。
    fireEvent.click(screen.getByTitle(/ · D:\\workspace$/));
    expect(setActive).toHaveBeenCalledWith("shell-one");

    fireEvent.click(screen.getByRole("button", { name: "create-terminal" }));
    expect(createUserTerminal).toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("file.closeTab"));
    expect(kill).toHaveBeenCalledWith("shell-one");
  });
});
