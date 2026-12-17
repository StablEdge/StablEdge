/**
 * `useAgentStreamE2eObserver` 单测：锁住 P10-5b 评审收口（finding 1 / 2 / 3）
 * 的旁路通道契约。
 *
 * 主断言：
 *   - 收到 `done` 终结帧后，`<body data-e2e-last-stream-event>` 被写入对应
 *     `type / streamId / reason / e2eFakeSidecar` 四字段（finding 2：
 *     `e2eFakeSidecar` 字段是 abort 帧来源的唯一鉴别器）；
 *   - sidecar fake 帧（带 `e2e_fake_sidecar=true`）→ `e2eFakeSidecar=true`；
 *     host 自合成兜底 / 生产路径帧（不带该字段）→ `e2eFakeSidecar=false`；
 *   - **不**记录 `error` 帧（finding 3：`error.message` 是真实用户/系统
 *     内容，落到全局 dataset 会破坏隐私边界；abort 主断言走 `done` 路径
 *     不需要 error 帧）；
 *   - 非终结帧（status / token / tool_*）**不**写入；
 *   - 缺 `stream_id` 字段的帧**不**写入；
 *   - 组件卸载后 listener 解绑，新的事件不再写 dataset。
 *
 * 这条测试对评审至关重要：它锁住"abort 链路真实命中"在 spec 层的可观察
 * 证据来源；如果未来谁误把本 hook 改坏（例如改成只在 `import.meta.env`
 * 下挂载、或忘记把 `e2e_fake_sidecar` 字段透到 dataset），单测会立刻 fail
 * 而不必等 e2e:smoke 跑出来。
 */
import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentStreamE2eObserver } from "./useAgentStreamE2eObserver";
import type { AgentStreamEvent } from "../../platform/events";
import type { Event } from "../../platform/listen";

type EventHandler = (event: Event<AgentStreamEvent>) => void;

const listenHostEventMock = vi.hoisted(() =>
  vi.fn<(name: string, handler: EventHandler) => Promise<() => void>>(),
);
const unlistenMock = vi.hoisted(() => vi.fn<() => void>());

vi.mock("../../platform/listen", () => ({
  listenHostEvent: listenHostEventMock,
}));

function emitEvent(payload: AgentStreamEvent): void {
  const calls = listenHostEventMock.mock.calls;
  if (calls.length === 0) {
    throw new Error("listenHostEvent 还未被 hook 调用，无法注入事件");
  }
  const [, handler] = calls[calls.length - 1] as [string, EventHandler];
  handler({
    event: "agent_stream",
    id: 0,
    payload,
  } as Event<AgentStreamEvent>);
}

function getSnapshot(): Record<string, unknown> | null {
  const raw = document.body.dataset.e2eLastStreamEvent;
  if (typeof raw !== "string" || !raw) return null;
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("useAgentStreamE2eObserver", () => {
  beforeEach(() => {
    listenHostEventMock.mockReset();
    unlistenMock.mockReset();
    listenHostEventMock.mockResolvedValue(unlistenMock);
    delete document.body.dataset.e2eLastStreamEvent;
  });

  afterEach(() => {
    delete document.body.dataset.e2eLastStreamEvent;
  });

  it("挂载时订阅 EVENT.HOST.AGENT_STREAM", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });
    expect(listenHostEventMock).toHaveBeenCalledTimes(1);
    expect(listenHostEventMock.mock.calls[0]?.[0]).toBe("agent_stream");
  });

  it("sidecar-originated aborted done 帧（e2e_fake_sidecar=true）→ e2eFakeSidecar=true", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({
        type: "done",
        stream_id: "stream-abc",
        reason: "aborted",
        e2e_fake_sidecar: true,
      } as AgentStreamEvent);
    });

    expect(getSnapshot()).toEqual({
      type: "done",
      streamId: "stream-abc",
      reason: "aborted",
      e2eFakeSidecar: true,
    });
  });

  it("host 自合成 aborted done 帧（无 e2e_fake_sidecar）→ e2eFakeSidecar=false", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    // Tauri host 在 abort 兜底分支自合成的 done 帧只塞 type/reason/stream_id，
    // 不会带 e2e_fake_sidecar 字段。spec 据此区分"sidecar 真发"与"host 兜底"。
    act(() => {
      emitEvent({
        type: "done",
        stream_id: "stream-abc",
        reason: "aborted",
      } as AgentStreamEvent);
    });

    expect(getSnapshot()).toEqual({
      type: "done",
      streamId: "stream-abc",
      reason: "aborted",
      e2eFakeSidecar: false,
    });
  });

  it("e2e_fake_sidecar 字段值为非 true 字面量时不蒙混（拒绝 truthy 但非 true 的输入）", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    // 防御：宽 SSE payload 里如果出现 `"true"` 字符串、`1`、非空对象等
    // truthy 值，必须**不**视为开启——否则未来某天 sidecar 序列化坏了
    // 把布尔写成字符串，spec 还是会假绿。
    for (const dirty of ["true", "1", 1, "yes", {}, []] as unknown[]) {
      delete document.body.dataset.e2eLastStreamEvent;
      act(() => {
        emitEvent({
          type: "done",
          stream_id: "stream-abc",
          reason: "aborted",
          e2e_fake_sidecar: dirty,
        } as AgentStreamEvent);
      });
      expect(getSnapshot()?.e2eFakeSidecar).toBe(false);
    }
  });

  it("收到正常 done 帧（无 reason）时 reason 落 null、e2eFakeSidecar 落 false", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({ type: "done", stream_id: "stream-abc" } as AgentStreamEvent);
    });

    expect(getSnapshot()).toEqual({
      type: "done",
      streamId: "stream-abc",
      reason: null,
      e2eFakeSidecar: false,
    });
  });

  it("error 帧不写 dataset（finding 3：避免 message 真实用户/系统内容泄漏到全局 dataset）", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({
        type: "error",
        stream_id: "stream-abc",
        message: "boom",
      } as AgentStreamEvent);
    });

    expect(document.body.dataset.e2eLastStreamEvent).toBeUndefined();
  });

  it("非终结帧（status / token / tool_call）不写 dataset", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({
        type: "token",
        stream_id: "stream-abc",
        content: "hello",
      } as AgentStreamEvent);
      emitEvent({ type: "status", stream_id: "stream-abc", text: "thinking" } as AgentStreamEvent);
      emitEvent({
        type: "tool_call",
        stream_id: "stream-abc",
        name: "search",
      } as AgentStreamEvent);
    });

    expect(document.body.dataset.e2eLastStreamEvent).toBeUndefined();
  });

  it("缺 stream_id 字段的 done 帧不写 dataset（防坏帧污染观察通道）", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({ type: "done", reason: "aborted" } as AgentStreamEvent);
    });

    expect(document.body.dataset.e2eLastStreamEvent).toBeUndefined();
  });

  it("后续帧覆盖前一帧，永远反映最近一次终结状态", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({
        type: "done",
        stream_id: "stream-1",
        reason: "aborted",
        e2e_fake_sidecar: true,
      } as AgentStreamEvent);
    });
    expect(getSnapshot()).toMatchObject({
      streamId: "stream-1",
      reason: "aborted",
      e2eFakeSidecar: true,
    });

    act(() => {
      emitEvent({ type: "done", stream_id: "stream-2" } as AgentStreamEvent);
    });
    expect(getSnapshot()).toMatchObject({
      streamId: "stream-2",
      reason: null,
      e2eFakeSidecar: false,
    });
  });

  it("dataset 不会泄漏 message / content / text 等用户内容字段（finding 3）", async () => {
    renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      emitEvent({
        type: "done",
        stream_id: "stream-abc",
        reason: "aborted",
        e2e_fake_sidecar: true,
        // 故意塞一些"看起来用户内容"的字段——hook 必须只挑选 type/streamId/
        // reason/e2e_fake_sidecar 四个字段，其它一律不写入。
        message: "secret-user-message",
        content: "secret-token-content",
        text: "secret-status-text",
      } as AgentStreamEvent);
    });

    const snap = getSnapshot();
    expect(snap).toBeTruthy();
    if (!snap) return;
    expect(Object.keys(snap).sort()).toEqual(
      ["e2eFakeSidecar", "reason", "streamId", "type"].sort(),
    );
    expect(JSON.stringify(snap)).not.toContain("secret-");
  });

  it("卸载时调用 unlisten 解绑", async () => {
    const { unmount } = renderHook(() => useAgentStreamE2eObserver());
    await act(async () => {
      await Promise.resolve();
    });

    unmount();
    expect(unlistenMock).toHaveBeenCalledTimes(1);
  });
});
