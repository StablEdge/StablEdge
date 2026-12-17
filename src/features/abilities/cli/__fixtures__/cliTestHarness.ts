/**
 * CLI 前端测试共用的 ipc mock 工具（写法照 McpSection.test.tsx）。只给测试用，不进运行代码。
 *
 * 用法：测试文件里用 `vi.hoisted` 建 `invoke` 与 `listeners`，再用本文件的 `route` / `fire`。
 */
import { act } from "@testing-library/react";
import type { Mock } from "vitest";

export type CommandHandlers = Record<string, (args: Record<string, unknown>) => unknown>;
export type HostListeners = Map<string, (event: { payload: unknown }) => void>;

/** 按命令名分发 mock 返回；handler 抛错时以 rejected promise 返回。 */
export function route(invoke: Mock, handlers: CommandHandlers): void {
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    try {
      return Promise.resolve(handlers[cmd]?.(args));
    } catch (error: unknown) {
      return Promise.reject(error);
    }
  });
}

export function fire(listeners: HostListeners, name: string, payload: unknown = {}): void {
  act(() => listeners.get(name)?.({ payload }));
}

export function callsOf(invoke: Mock, cmd: string): unknown[][] {
  return invoke.mock.calls.filter(([name]) => name === cmd);
}
