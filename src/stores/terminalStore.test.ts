import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import type { TerminalSessionInfo } from "../generated/commands";
import { useTerminalStore } from "./terminalStore";
import {
  DEFAULT_TERMINAL_CMD_COMMAND_LINE,
  DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE,
} from "../shared/prefs/terminalPrefs";

const invokeCmdMock = vi.hoisted(() => vi.fn());
// 默认 shell 随宿主平台变：这里固定平台，用例在 Windows 和 Linux 上跑出来一样。
const isLinuxHostMock = vi.hoisted(() => vi.fn(() => false));

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: { is: () => false },
}));
vi.mock("../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/hostPlatform")>()),
  isLinuxHost: isLinuxHostMock,
}));

function session(shellId: string, owner: "agent" | "user" = "user"): TerminalSessionInfo {
  return {
    shell_id: shellId,
    owner,
    kind: "local",
    shell: "power_shell",
    status: "running",
    command: "echo hi",
    cwd: "/ws",
    created_at_ms: Number(shellId.split("-").pop() ?? 0),
    exit_code: null,
    process_id: 4242,
    log_path: `/ws/.stabledge/.cache/terminal_log/${shellId}.txt`,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  isLinuxHostMock.mockReturnValue(false);
  useTerminalStore.setState({
    sessions: [],
    activeShellId: null,
    activeOutput: null,
    open: false,
    error: null,
    viewportRows: 30,
    viewportCols: 120,
  });
});

describe("terminalStore.refreshList", () => {
  it("auto-selects the first session when no active is set", async () => {
    invokeCmdMock.mockResolvedValue([session("term-1"), session("term-2")]);
    await useTerminalStore.getState().refreshList();
    const s = useTerminalStore.getState();
    expect(s.sessions).toHaveLength(2);
    expect(s.activeShellId).toBe("term-1");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_LIST);
  });

  it("keeps the active session when it still exists", async () => {
    useTerminalStore.setState({ activeShellId: "term-2" });
    invokeCmdMock.mockResolvedValue([session("term-1"), session("term-2")]);
    await useTerminalStore.getState().refreshList();
    expect(useTerminalStore.getState().activeShellId).toBe("term-2");
  });

  it("re-points active to the first session when the previous one vanished", async () => {
    useTerminalStore.setState({ activeShellId: "term-gone" });
    invokeCmdMock.mockResolvedValue([session("term-9")]);
    await useTerminalStore.getState().refreshList();
    expect(useTerminalStore.getState().activeShellId).toBe("term-9");
  });
});

describe("terminalStore mutations", () => {
  it("createUserTerminal defaults to the system default shell (PowerShell)", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TERMINAL_CREATE) return session("term-new");
      if (cmd === CMD.TERMINAL_LIST) return [session("term-new")];
      return undefined;
    });
    const info = await useTerminalStore.getState().createUserTerminal();
    const s = useTerminalStore.getState();
    expect(info?.shell_id).toBe("term-new");
    expect(s.activeShellId).toBe("term-new");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_CREATE, {
      shell: "power_shell",
      shellCommandLine: DEFAULT_TERMINAL_POWERSHELL_COMMAND_LINE,
      rows: 30,
      cols: 120,
    });
  });

  it("createUserTerminal asks for bash without a Windows command line on Linux", async () => {
    isLinuxHostMock.mockReturnValue(true);
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TERMINAL_CREATE) return { ...session("term-sh"), shell: "bash" };
      if (cmd === CMD.TERMINAL_LIST) return [{ ...session("term-sh"), shell: "bash" }];
      return undefined;
    });

    const info = await useTerminalStore.getState().createUserTerminal();

    expect(info?.shell).toBe("bash");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_CREATE, {
      shell: "bash",
      rows: 30,
      cols: 120,
    });
  });

  it("createUserTerminal forwards the selected shell kind", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TERMINAL_CREATE) return { ...session("term-cmd"), shell: "cmd" };
      if (cmd === CMD.TERMINAL_LIST) return [{ ...session("term-cmd"), shell: "cmd" }];
      return undefined;
    });

    const info = await useTerminalStore.getState().createUserTerminal(undefined, "cmd");

    expect(info?.shell).toBe("cmd");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_CREATE, {
      shell: "cmd",
      shellCommandLine: DEFAULT_TERMINAL_CMD_COMMAND_LINE,
      rows: 30,
      cols: 120,
    });
  });

  it("新终端直接使用当前工作区网格作为 PTY 首帧尺寸", async () => {
    useTerminalStore.getState().setViewportGrid(42, 132);
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TERMINAL_CREATE) return session("term-sized");
      if (cmd === CMD.TERMINAL_LIST) return [session("term-sized")];
      return undefined;
    });

    await useTerminalStore.getState().createUserTerminal();

    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.TERMINAL_CREATE,
      expect.objectContaining({ rows: 42, cols: 132 }),
    );
  });

  it("forwards a selected composite member without accepting a cwd", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TERMINAL_CREATE) return session("term-member");
      if (cmd === CMD.TERMINAL_LIST) return [session("term-member")];
      return undefined;
    });
    await useTerminalStore.getState().createUserTerminal(undefined, undefined, "workspace-backend");
    expect(invokeCmdMock).toHaveBeenCalledWith(
      CMD.TERMINAL_CREATE,
      expect.objectContaining({ memberWorkspaceUuid: "workspace-backend" }),
    );
    expect(invokeCmdMock.mock.calls[0]?.[1]).not.toHaveProperty("cwd");
  });

  it("write sends input then reads the active session", async () => {
    useTerminalStore.setState({ activeShellId: "term-1" });
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.TERMINAL_READ) return { shell_id: "term-1", status: "running", output: "ok" };
      return undefined;
    });
    await useTerminalStore.getState().write("term-1", "ls");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_WRITE, {
      shellId: "term-1",
      input: "ls",
    });
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_READ, { shellId: "term-1" });
  });

  it("kill removes the shell immediately without re-reading a stale running entry", async () => {
    useTerminalStore.setState({
      sessions: [session("term-1"), session("term-2")],
      activeShellId: "term-1",
      activeOutput: { shell_id: "term-1" } as never,
    });
    await useTerminalStore.getState().kill("term-1");
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_KILL, { shellId: "term-1" });
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.TERMINAL_LIST);
    expect(useTerminalStore.getState().sessions.map((item) => item.shell_id)).toEqual(["term-2"]);
    expect(useTerminalStore.getState().activeShellId).toBe("term-2");
    expect(useTerminalStore.getState().activeOutput).toBeNull();
  });

  it("records an error when a command rejects", async () => {
    invokeCmdMock.mockRejectedValue(new Error("boom"));
    await useTerminalStore.getState().refreshList();
    expect(useTerminalStore.getState().error).toContain("boom");
  });
});
