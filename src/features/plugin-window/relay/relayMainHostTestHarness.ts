/** `relayMainHost` 单测共用的桩：假宿主命令、请求载荷与等待微任务。只给 `*.test.ts` 用。 */
import { vi } from "vitest";
import {
  PLUGIN_WINDOW_RELAY_OP as OP,
  type PluginWindowRelayMainRequest,
  type PluginWindowRelayMainResult,
  type PluginWindowRelayRequestPayload,
} from "../../../platform/pluginWindowRelayCommands";
import type { PluginWindowRelayHandler } from "./relayHandlers";
import type { PluginWindowRelayMainDeps } from "./relayMainHost";

export const EPOCH = 7;
export const PLUGIN = "com.example.float";
export const INSTANCE = "inst-window-1";
export const OTHER_INSTANCE = "inst-window-2";
export const THREAD = "thread-abc";

export function request(
  method: string,
  overrides: Partial<PluginWindowRelayRequestPayload> = {},
): PluginWindowRelayRequestPayload {
  return {
    relay_id: "relay-1",
    plugin_id: PLUGIN,
    workspace_id: "float",
    instance_id: INSTANCE,
    method,
    params: { message: "hi" },
    granted: ["agent.lite"],
    user_activated: true,
    ...overrides,
  };
}

export interface Harness {
  deps: PluginWindowRelayMainDeps;
  calls: PluginWindowRelayMainRequest[];
  deliver: (payload: PluginWindowRelayRequestPayload) => void;
  pageHide: () => void;
  unlisten: ReturnType<typeof vi.fn>;
  setDelivered: (value: boolean) => void;
  stopStaleRun: ReturnType<typeof vi.fn>;
}

export function harness(handler?: PluginWindowRelayHandler): Harness {
  const calls: PluginWindowRelayMainRequest[] = [];
  let delivered = true;
  let listener: ((payload: PluginWindowRelayRequestPayload) => void) | null = null;
  let hide: (() => void) | null = null;
  const unlisten = vi.fn();
  const stopStaleRun = vi.fn();
  const deps: PluginWindowRelayMainDeps = {
    main: vi.fn(async (req: PluginWindowRelayMainRequest): Promise<PluginWindowRelayMainResult> => {
      calls.push(req);
      return { delivered: req.op === OP.RESPOND ? delivered : false, epoch: EPOCH };
    }),
    listenRequests: async (next) => {
      listener = next;
      return unlisten;
    },
    resolveHandler: () => handler,
    stopStaleRun,
    onPageHide: (next) => {
      hide = next;
      return () => {
        hide = null;
      };
    },
  };
  return {
    deps,
    calls,
    deliver: (payload) => listener?.(payload),
    pageHide: () => hide?.(),
    unlisten,
    setDelivered: (value) => {
      delivered = value;
    },
    stopStaleRun,
  };
}

export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}
