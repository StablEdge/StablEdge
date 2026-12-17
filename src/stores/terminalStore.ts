import { create } from "zustand";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { useUiPreferences } from "./uiPreferencesStore";
import { defaultTerminalShell, terminalCommandLineFor } from "../shared/prefs/terminalPrefs";
import type {
  TerminalSessionInfo,
  TerminalReadResult,
  TerminalShellKind,
} from "../generated/commands";

/** 编辑区低频刷新 session 列表，让 agent 创建的终端自动出现在 terminal tab 中。 */
export const TERMINAL_CLOSED_LIST_POLL_INTERVAL_MS = 3000;

interface TerminalStore {
  /** 全部 session（agent + 用户创建）。 */
  sessions: TerminalSessionInfo[];
  /** 当前选中的 session id。 */
  activeShellId: string | null;
  /** 当前 session 的最近输出快照（tail）。 */
  activeOutput: TerminalReadResult | null;
  /** 兼容旧面板状态；terminal tab 路径不再依赖它。 */
  open: boolean;
  /** 最近一次操作错误（展示用）。 */
  error: string | null;
  /** 当前终端工作区可容纳的网格尺寸，供新 PTY 首帧直接使用。 */
  viewportRows: number;
  viewportCols: number;

  setOpen: (open: boolean) => void;
  setActive: (shellId: string) => void;
  setViewportGrid: (rows: number, cols: number) => void;
  /** 拉取 session 列表，并在需要时校正 activeShellId。 */
  refreshList: () => Promise<void>;
  /** 读取当前 session 输出。 */
  readActive: () => Promise<void>;
  /** 轮询一拍：刷新列表 + 读取当前输出。 */
  tick: () => Promise<void>;
  /** 用户新建一个终端。 */
  createUserTerminal: (
    command?: string,
    shell?: TerminalShellKind,
    memberWorkspaceUuid?: string,
  ) => Promise<TerminalSessionInfo | null>;
  /** 向某个 session 写入一行输入。 */
  write: (shellId: string, input: string) => Promise<void>;
  /** 关闭某个 session。 */
  kill: (shellId: string) => Promise<void>;
}

export const useTerminalStore = create<TerminalStore>((set, get) => ({
  sessions: [],
  activeShellId: null,
  activeOutput: null,
  open: false,
  error: null,
  viewportRows: 30,
  viewportCols: 120,

  setOpen: (open) => set({ open }),
  setActive: (shellId) => set({ activeShellId: shellId, activeOutput: null }),
  // 终端工作区的 ResizeObserver 在拖分隔条 / 侧栏过渡期间每帧都会回调；行列没变就
  // 原样返回旧 state，zustand 据此跳过通知，订阅者不会白跑一轮。
  setViewportGrid: (rows, cols) =>
    set((s) =>
      s.viewportRows === rows && s.viewportCols === cols
        ? s
        : { viewportRows: rows, viewportCols: cols },
    ),

  refreshList: async () => {
    try {
      const sessions = await invokeCmd(CMD.TERMINAL_LIST);
      const { activeShellId } = get();
      const stillExists = activeShellId && sessions.some((s) => s.shell_id === activeShellId);
      const nextActive = stillExists ? activeShellId : (sessions[0]?.shell_id ?? null);
      set({ sessions, activeShellId: nextActive, error: null });
    } catch (e) {
      set({ error: String(e) });
    }
  },

  readActive: async () => {
    const { activeShellId } = get();
    if (!activeShellId) {
      set({ activeOutput: null });
      return;
    }
    try {
      const out = await invokeCmd(CMD.TERMINAL_READ, { shellId: activeShellId });
      set({ activeOutput: out });
    } catch {
      // session 可能刚被清理；下一拍 refreshList 会校正 active。
    }
  },

  tick: async () => {
    await get().refreshList();
    await get().readActive();
  },

  createUserTerminal: async (command, shell, memberWorkspaceUuid) => {
    try {
      // 未显式指定 shell（统一「新建终端」入口）时，按「设置 > 系统」里的默认
      // 终端 shell 启动；显式指定（保留给程序化调用）则尊重传入值。
      const prefs = useUiPreferences.getState().values;
      const resolvedShell = shell ?? defaultTerminalShell(prefs);
      const args: {
        command?: string;
        shell?: TerminalShellKind;
        shellCommandLine?: string;
        memberWorkspaceUuid?: string;
        rows: number;
        cols: number;
      } = {
        shell: resolvedShell,
        rows: get().viewportRows,
        cols: get().viewportCols,
      };
      if (command) args.command = command;
      const shellCommandLine = terminalCommandLineFor(resolvedShell, prefs);
      if (shellCommandLine) args.shellCommandLine = shellCommandLine;
      if (memberWorkspaceUuid) args.memberWorkspaceUuid = memberWorkspaceUuid;
      const info = await invokeCmd(CMD.TERMINAL_CREATE, args);
      await get().refreshList();
      set({ activeShellId: info.shell_id, activeOutput: null, error: null });
      return info;
    } catch (e) {
      set({ error: String(e) });
      return null;
    }
  },

  write: async (shellId, input) => {
    try {
      await invokeCmd(CMD.TERMINAL_WRITE, { shellId, input });
      await get().readActive();
    } catch (e) {
      set({ error: String(e) });
    }
  },

  kill: async (shellId) => {
    try {
      await invokeCmd(CMD.TERMINAL_KILL, { shellId });
      // 后端 kill 只负责发出终止信号，进程状态异步收敛；若立刻 list，旧的 running
      // 条目会被重新读回，表现为点击关闭后标签毫无反应。命令成功即先从工作区移除，
      // 后续低频 refresh 会以最终进程状态校准。
      set((state) => {
        const sessions = state.sessions.filter((session) => session.shell_id !== shellId);
        const closedActive = state.activeShellId === shellId;
        return {
          sessions,
          activeShellId: closedActive ? (sessions[0]?.shell_id ?? null) : state.activeShellId,
          activeOutput: closedActive ? null : state.activeOutput,
          error: null,
        };
      });
    } catch (e) {
      set({ error: String(e) });
    }
  },
}));
