import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { createSegment } from "../../../stores/renderTurnsSegments";
import { useConversationFindStore } from "../../conversation-find/conversationFindStore";
import { readAnchor, useAnchorWindow } from "./useAnchorWindow";
import { projectRenderSegments } from "./projectSegments";

const host = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../../../platform/invoke", () => ({ invokeCmd: host.invoke }));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: (select: (state: object) => unknown) => select({ hydratedRevisionByThread: {} }),
}));
const store = useConversationFindStore;
const near = createSegment("t", "near", 10, "user", "user", "near");
const far = createSegment("t", "far", 1, "user", "user", "far");
const live = [createSegment("t", "now", 100, "assistant", "assistant_final", "live")];
const response = (segment = far) => ({
  found: true,
  legacy: false,
  revision: 7,
  segmentsJson: JSON.stringify([segment]),
});

beforeEach(() => {
  host.invoke.mockReset();
  store.setState({ byThread: {}, revealByThread: {} });
});

describe("独立历史锚点", () => {
  it("目标消失不调用分块水合，取消后不消费响应", async () => {
    host.invoke.mockResolvedValue({ ...response(), found: false });
    expect((await readAnchor("t", far.id, () => true))?.segments).toEqual([]);
    await expect(readAnchor("t", far.id, () => false)).resolves.toBeNull();
    expect(host.invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      CMD.THREAD_ANCHOR_WINDOW,
      CMD.THREAD_ANCHOR_WINDOW,
    ]);
  });

  it("旧消息跳转优先最终正文而非 thinking", async () => {
    host.invoke
      .mockResolvedValueOnce({ legacy: true, found: false, revision: 7 })
      .mockResolvedValueOnce({
        totalCount: 1,
        nextOrd: null,
        revision: 7,
        segmentsJson: JSON.stringify([
          {
            id: "old",
            role: "assistant",
            timestamp: 2,
            thinkingContent: "hidden",
            content: "answer",
          },
        ]),
      });
    const view = await readAnchor("t", "old", () => true);
    expect(view?.segments.find((s) => s.id === view.legacyId)?.segType).toBe("assistant_final");
  });

  it("旧消息 id 重定向到正文段不二次分块读取", async () => {
    host.invoke
      .mockResolvedValueOnce({ legacy: true, found: false, revision: 7 })
      .mockResolvedValueOnce({
        totalCount: 1,
        nextOrd: null,
        revision: 7,
        segmentsJson: JSON.stringify([
          {
            id: "old",
            role: "assistant",
            timestamp: 2,
            thinkingContent: "hidden",
            content: "answer",
          },
        ]),
      });
    store.getState().requestReveal("t", "old");
    const { result } = renderHook(() =>
      useAnchorWindow(
        "t",
        true,
        store((s) => s.revealByThread.t),
        live,
        [],
        7,
      ),
    );
    await waitFor(() => expect(result.current.rows?.at(-1)?.content).toBe("answer"));
    expect(store.getState().revealByThread.t.segmentId).toBe(result.current.rows?.at(-1)?.id);
    expect(host.invoke).toHaveBeenCalledTimes(2);
  });

  it("仅有本地实况仍取库内邻域；旧请求晚返不覆盖下一目标", async () => {
    let resolve!: (value: unknown) => void;
    host.invoke
      .mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      )
      .mockResolvedValueOnce(response(near));
    store.getState().requestReveal("t", far.id, 0, 7);
    const { result } = renderHook(() => {
      const request = store((s) => s.revealByThread.t);
      return useAnchorWindow("t", true, request, live, [], 7);
    });
    act(() => store.getState().requestReveal("t", near.id, 0, 7));
    await waitFor(() => expect(result.current.rows?.[0]?.id).toBe(near.id));
    await act(async () => {
      resolve(response());
    });
    expect(result.current.rows?.[0]?.id).toBe(near.id);
    const rendered = projectRenderSegments(
      [...(result.current.rows ?? []), ...live],
      undefined,
      near.id,
    );
    expect(rendered.map((s) => s.id)).toEqual([near.id, live[0].id]);
  });

  it("同一已定位段内切换命中不重读宿主", async () => {
    host.invoke.mockResolvedValue(response());
    store.getState().requestReveal("t", far.id, 0, 7);
    const { result } = renderHook(() =>
      useAnchorWindow(
        "t",
        true,
        store((s) => s.revealByThread.t),
        live,
        [],
        7,
      ),
    );
    await waitFor(() => expect(result.current.rows?.[0]?.id).toBe(far.id));
    act(() => store.getState().requestReveal("t", far.id, 1, 7));
    expect(result.current.rows?.[0]?.id).toBe(far.id);
    expect(host.invoke).toHaveBeenCalledTimes(1);
  });

  it("消息被撤回时结束定位并提示失效，区别于查库失败", async () => {
    host.invoke
      .mockResolvedValueOnce({ ...response(), found: false })
      .mockRejectedValueOnce(new Error("read failed"));
    store.getState().requestReveal("t", far.id);
    const { result } = renderHook(() =>
      useAnchorWindow(
        "t",
        true,
        store((s) => s.revealByThread.t),
        live,
        [],
        7,
      ),
    );
    await waitFor(() => expect(result.current.notice).toBe("gone"));
    expect(store.getState().revealByThread.t).toBeUndefined();
    act(() => store.getState().requestReveal("t", near.id));
    await waitFor(() => expect(result.current.notice).toBe("error"));
    expect(host.invoke).toHaveBeenCalledTimes(2);
  });

  it("翻页中途换修订号不混排，作废查找并重新扫描", async () => {
    host.invoke
      .mockResolvedValueOnce({ ...response(), hasAfter: true, afterId: near.id })
      .mockResolvedValueOnce({ ...response(near), revision: 8 });
    store.getState().requestReveal("t", far.id, 0, 7);
    const { result } = renderHook(() =>
      useAnchorWindow(
        "t",
        true,
        store((s) => s.revealByThread.t),
        live,
        [],
        7,
      ),
    );
    await waitFor(() => expect(result.current.after).toBe(true));
    await act(async () => result.current.load("after"));
    expect(result.current.rows).toBeUndefined();
    expect(store.getState().byThread.t.staleNonce).toBe(1);
    expect(host.invoke).toHaveBeenLastCalledWith(CMD.THREAD_ANCHOR_WINDOW, {
      threadId: "t",
      segmentId: near.id,
    });
  });

  it("A → B → A：复用原窗口，切走前的续读晚返不移动视口或覆盖新页", async () => {
    const bound = (ord: number) => ({ seqNo: ord, createdAt: 1, ord });
    const first = {
      ...response(),
      first: bound(1),
      last: bound(1),
      hasAfter: true,
      afterId: near.id,
    };
    const second = { ...response(near), first: bound(10), last: bound(10) };
    let resolve!: (page: unknown) => void;
    host.invoke
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      )
      .mockResolvedValueOnce(second);
    store.getState().requestReveal("t", far.id);
    const { result, rerender } = renderHook(
      (active: boolean) =>
        useAnchorWindow(
          "t",
          active,
          store((s) => s.revealByThread.t),
          live,
          [],
          7,
        ),
      { initialProps: true },
    );
    await waitFor(() => expect(result.current.after).toBe(true));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.load("after");
    });
    rerender(false);
    expect(result.current.rows).toBeUndefined();
    rerender(true);
    expect(result.current.rows?.[0].id).toBe(far.id);
    await act(async () => result.current.load("after"));
    expect(result.current.focus?.id).toBe(near.id);
    await act(async () => {
      resolve({ ...second, revision: 8 });
      await pending;
    });
    expect(result.current.rows?.map((s) => s.id)).toEqual([far.id, near.id]);
    expect(result.current.focus?.id).toBe(near.id);
    expect(host.invoke).toHaveBeenCalledTimes(3);
  });

  it("不前进的续读停在当前窗口，不循环请求", async () => {
    const bound = { seqNo: 1, createdAt: 1, ord: 10 };
    host.invoke.mockResolvedValue({
      ...response(),
      first: bound,
      last: bound,
      hasAfter: true,
      afterId: far.id,
    });
    store.getState().requestReveal("t", far.id);
    const { result } = renderHook(() =>
      useAnchorWindow(
        "t",
        true,
        store((s) => s.revealByThread.t),
        live,
        [],
        7,
      ),
    );
    await waitFor(() => expect(result.current.after).toBe(true));
    await act(async () => result.current.load("after"));
    expect(result.current.after).toBe(false);
    expect(result.current.rows?.[0]?.id).toBe(far.id);
    await act(async () => result.current.load("after"));
    expect(host.invoke).toHaveBeenCalledTimes(2);
  });

  it("首屏还没返回时，长实况尾巴不能挤掉远端命中", () => {
    const stream = Array.from({ length: 120 }, (_, i) =>
      createSegment("t", "now", i + 100, "assistant", "assistant_final", "live"),
    );
    const view = projectRenderSegments([far, ...stream], undefined, far.id);
    expect(view[0]).toBe(far);
    expect(view.at(-1)).toBe(stream.at(-1));
    expect(view.length).toBeLessThan(stream.length);
  });

  it("版本漂移清掉旧偏移并要求重新查找", async () => {
    host.invoke.mockResolvedValue({ ...response(), revision: 8 });
    store.getState().requestReveal("t", far.id, 0, 7);
    renderHook(() =>
      useAnchorWindow(
        "t",
        true,
        store((s) => s.revealByThread.t),
        live,
        [],
        7,
      ),
    );
    await waitFor(() => expect(store.getState().byThread.t?.staleNonce).toBe(1));
    expect(store.getState().revealByThread.t).toBeUndefined();
  });
});
