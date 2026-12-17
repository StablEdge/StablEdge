import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { registerTerminalShellIntegration } from "./terminalShellIntegration";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

const invokeCmdMock = vi.mocked(invokeCmd);

describe("terminalShellIntegration", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    invokeCmdMock.mockResolvedValue(undefined);
  });

  it("records a command only after the matching completion marker", async () => {
    const handlers: { osc?: (data: string) => boolean } = {};
    const terminal = {
      parser: {
        registerOscHandler: (_code: number, next: (data: string) => boolean) => {
          handlers.osc = next;
          return { dispose: vi.fn() };
        },
      },
    } as unknown as Terminal;
    const recorded = vi.fn();

    registerTerminalShellIntegration(terminal, {
      shellId: "term-1",
      getCwd: () => "D:\\workspace",
      onRecorded: recorded,
    });

    const command = "git status --short";
    expect(handlers.osc?.(`E;stabledge;${btoa(command)}`)).toBe(true);
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(handlers.osc?.("D;stabledge;0")).toBe(true);
    await Promise.resolve();

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.TERMINAL_HISTORY_RECORD, {
      shellId: "term-1",
      command,
      cwd: "D:\\workspace",
      exitCode: 0,
    });
    expect(recorded).toHaveBeenCalledOnce();
  });

  it("fires onCommandCompleted per non-empty command, independent of history recording", async () => {
    const handlers: { osc?: (data: string) => boolean } = {};
    const terminal = {
      parser: {
        registerOscHandler: (_code: number, next: (data: string) => boolean) => {
          handlers.osc = next;
          return { dispose: vi.fn() };
        },
      },
    } as unknown as Terminal;
    const completed = vi.fn();
    invokeCmdMock.mockRejectedValue(new Error("history unavailable"));

    registerTerminalShellIntegration(terminal, {
      shellId: "term-1",
      getCwd: () => "D:\\workspace",
      onCommandCompleted: completed,
    });

    // 空命令（直接回车）不算一次命令执行。
    handlers.osc?.(`E;stabledge;${btoa("   ")}`);
    handlers.osc?.("D;stabledge;0");
    expect(completed).not.toHaveBeenCalled();

    // 历史落库失败也照常通知：文件工作区刷新不依赖历史记录成功。
    const command = "mkdir out && touch out/a.txt";
    handlers.osc?.(`E;stabledge;${btoa(command)}`);
    handlers.osc?.("D;stabledge;1");
    expect(completed).toHaveBeenCalledOnce();
    expect(completed).toHaveBeenCalledWith({ command, exitCode: 1 });
    await Promise.resolve();
    expect(completed).toHaveBeenCalledOnce();
  });

  it("ignores OSC 633 emitted by other integrations", () => {
    const handlers: { osc?: (data: string) => boolean } = {};
    const terminal = {
      parser: {
        registerOscHandler: (_code: number, next: (data: string) => boolean) => {
          handlers.osc = next;
          return { dispose: vi.fn() };
        },
      },
    } as unknown as Terminal;
    registerTerminalShellIntegration(terminal, {
      shellId: "term-1",
      getCwd: () => "",
    });

    expect(handlers.osc?.("A")).toBe(false);
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });
});
