import { describe, expect, it, vi } from "vitest";
import type { Event } from "./listen";

type EventCallback<T> = (event: Event<T>) => void;

vi.mock("./log", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { createListenMultiplexer } = await import("./listenMultiplex");

function fakeNative() {
  const handlers: EventCallback<unknown>[] = [];
  const nativeUnlisten = vi.fn();
  const nativeListen = vi.fn(async (_name: string, handler: EventCallback<unknown>) => {
    handlers.push(handler);
    return nativeUnlisten;
  });
  const emit = (payload: unknown) => {
    for (const handler of handlers)
      handler({ event: "agent_stream", id: 1, payload } as Event<unknown>);
  };
  return { nativeListen, nativeUnlisten, emit };
}

describe("listenMultiplex：同名事件共用一个原生监听（0.4.7 B1）", () => {
  it("多个订阅者只挂一次原生监听，各自收到同一帧", async () => {
    const { nativeListen, emit } = fakeNative();
    const listen = createListenMultiplexer(nativeListen);
    const a = vi.fn();
    const b = vi.fn();

    await listen("agent_stream", a);
    await listen("agent_stream", b);
    emit({ stream_id: "s1" });

    expect(nativeListen).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("退订只移出本地集合，不注销原生监听；之后的帧不再送给它", async () => {
    const { nativeListen, nativeUnlisten, emit } = fakeNative();
    const listen = createListenMultiplexer(nativeListen);
    const a = vi.fn();
    const b = vi.fn();

    const unlistenA = await listen("agent_stream", a);
    await listen("agent_stream", b);
    unlistenA();
    unlistenA();
    emit({ stream_id: "s2" });

    expect(nativeUnlisten).not.toHaveBeenCalled();
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);

    const c = vi.fn();
    await listen("agent_stream", c);
    emit({ stream_id: "s3" });
    expect(nativeListen).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(1);
  });

  it("同一个 handler 订阅两次各自独立退订", async () => {
    const { nativeListen, emit } = fakeNative();
    const listen = createListenMultiplexer(nativeListen);
    const handler = vi.fn();

    const first = await listen("agent_stream", handler);
    await listen("agent_stream", handler);
    first();
    emit({});

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("一个订阅者抛错不影响同一帧分发给其他订阅者", async () => {
    const { nativeListen, emit } = fakeNative();
    const listen = createListenMultiplexer(nativeListen);
    const after = vi.fn();

    await listen("agent_stream", () => {
      throw new Error("boom");
    });
    await listen("agent_stream", after);
    emit({});

    expect(after).toHaveBeenCalledTimes(1);
  });

  it("原生监听失败时把错误交给订阅方，下次订阅重新挂", async () => {
    const nativeListen = vi
      .fn()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(vi.fn());
    const listen = createListenMultiplexer(nativeListen);

    await expect(listen("agent_stream", vi.fn())).rejects.toThrow("denied");
    await expect(listen("agent_stream", vi.fn())).resolves.toBeTypeOf("function");
    expect(nativeListen).toHaveBeenCalledTimes(2);
  });
});
