import { describe, expect, it, vi } from "vitest";
import fixture from "../../../tests/fixtures/team/worker_group.json";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import { handleWorkerDone, handleWorkerSpawned } from "./streamWorkers";

/**
 * 与宿主无头落段（`src-tauri/src/commands/agent/headless_workers.rs`）对拍：同一串帧，
 * 两边得到的 `worker_group` 段逐字段相等（fixture `tests/fixtures/team/worker_group.json`）。
 */
describe("worker_group fixture shared with the host", () => {
  it("builds the same segment as the headless transcript", () => {
    const state = { segmentsByThread: {} } as Partial<ChatState> as ChatState;
    const ctx: StreamContext = {
      threadId: "office-1",
      assistantTurnId: "turn-1",
      get: () => state,
      set: vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
        Object.assign(state, typeof updater === "function" ? updater(state) : updater);
      }),
      scheduleSave: vi.fn(),
    };
    for (const frame of fixture.frames as Record<string, unknown>[]) {
      if (frame.type === "worker_spawned") handleWorkerSpawned(frame, ctx);
      if (frame.type === "worker_done") handleWorkerDone(frame, ctx);
    }
    const [segment] = state.segmentsByThread["office-1"];
    // JSON 往返：去掉值为 undefined 的键，与宿主落库后的形状比。
    const stored = JSON.parse(JSON.stringify(segment));
    expect({
      segType: stored.segType,
      content: stored.content,
      metadata: stored.metadata,
    }).toEqual(fixture.segment);
  });
});
