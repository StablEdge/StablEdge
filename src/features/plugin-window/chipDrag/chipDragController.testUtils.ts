/**
 * chipDragController.test.ts 与 chipDragController.fallback.test.ts 共用的夹具：
 * 包裹声明与常用回包、轮询帧构造、可手动推进轮询与兜底定时的控制器 harness。
 */
import { expect, vi } from "vitest";
import {
  PLUGIN_CHIP_DRAG_SIGNAL as SIGNAL,
  type PluginChipDragPollResult,
} from "../../../platform/pluginChipDrag";
import type { PluginChatChipDecl } from "../../chat/plugin-chip-drag/pluginChipPort";
import { ChipDragShellController, type ChipDragShellDeps } from "./chipDragController";
import { CHIP_DRAG_OUTCOME_FALLBACK_MS } from "./constants";

export const INSTANCE = "window-instance";
export const DRAG = "d1";
export const DECL: PluginChatChipDecl = {
  pluginId: "com.example.notes",
  pluginName: "Notes",
  verified: true,
  chipId: "note",
  title: "Note",
  description: null,
  iconDataUrl: null,
  publisher: null,
  open: { kind: "none", id: null },
};
export const SETTLED_ELSEWHERE = { inserted: false, delivered: false };
export const INSERTED = { inserted: true };
export const NOT_INSERTED = { inserted: false };
export const START = { phase: "start", drag_id: DRAG, chip: "note" };
export const END = { phase: "end", drag_id: DRAG };

export function frame(patch: Partial<PluginChipDragPollResult> = {}): PluginChipDragPollResult {
  return {
    over_self: { x: 10, y: 20 },
    over_main: false,
    primary_down: true,
    escape_down: false,
    ...patch,
  };
}

export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function harness(relayImpl?: ChipDragShellDeps["relay"]) {
  const tasks: Array<() => void> = [];
  /** start 回包的兜底定时（与轮询分开放，`step` 只跑轮询）。 */
  const fallbacks: Array<() => void> = [];
  const frames: PluginChipDragPollResult[] = [];
  const preview = { show: vi.fn(), moveTo: vi.fn(), hide: vi.fn() };
  const relay = vi.fn<ChipDragShellDeps["relay"]>(
    relayImpl ??
      (async (params) => (params.phase === "start" ? { decl: DECL } : { inserted: true })),
  );
  const poll = vi.fn<ChipDragShellDeps["poll"]>(async () => frames.shift() ?? frame());
  // 宿主落下 release 后主窗口应答已插入；cancel 不插入。
  const signal = vi.fn<ChipDragShellDeps["signal"]>(async (request) => ({
    delivered: true,
    inserted: request.signal === SIGNAL.RELEASE,
  }));
  const deps: ChipDragShellDeps = {
    relay,
    poll,
    signal,
    schedule: (task, delayMs) => {
      const queue = delayMs === CHIP_DRAG_OUTCOME_FALLBACK_MS ? fallbacks : tasks;
      queue.push(task);
      return () => {
        const index = queue.indexOf(task);
        if (index >= 0) queue.splice(index, 1);
      };
    },
    preview,
  };
  const controller = new ChipDragShellController(INSTANCE, deps);
  return {
    controller,
    relay,
    poll,
    signal,
    preview,
    frames,
    tasks,
    fallbacks,
    /** 跑下一帧轮询。 */
    async step() {
      tasks.shift()?.();
      await flush();
    },
    /**
     * 发 start 并让中继与首帧轮询跑完。start 回包挂到拖拽结束才给，所以包一层返回，
     * 免得 `await` 把它一起等掉。
     */
    async begin(params: Record<string, unknown> = START): Promise<{ started: Promise<unknown> }> {
      const started = controller.handle(params);
      await flush();
      return { started };
    },
  };
}

export function signalled(
  signal: ReturnType<typeof harness>["signal"],
  kind: string,
  reason: string,
) {
  expect(signal).toHaveBeenCalledWith({
    instance_id: INSTANCE,
    drag_id: DRAG,
    signal: kind,
    reason,
  });
}
