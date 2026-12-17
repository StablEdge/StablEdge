import { beforeEach, describe, expect, it, vi } from "vitest";
import { useForkReleaseStore } from "./forkReleaseStore";
import { isForkGroupOpen } from "./forkExpandStore";
import { forkReleaseCandidate } from "./forkReleaseDrop";

beforeEach(() => {
  useForkReleaseStore.setState({ released: {}, last: null });
});

describe("forkReleaseStore（只存本机）", () => {
  it("释放记下原对话，撤销放回；last 只用于提示条", () => {
    const store = useForkReleaseStore.getState();
    store.release("f", "p");
    expect(useForkReleaseStore.getState().released).toEqual({ f: "p" });
    expect(useForkReleaseStore.getState().last).toEqual({ threadId: "f", seq: 1 });
    useForkReleaseStore.getState().undo();
    expect(useForkReleaseStore.getState().released).toEqual({});
    expect(useForkReleaseStore.getState().last).toBeNull();
  });

  it("每次释放 seq 自增；放回别的 fork 不清掉最近一次提示", () => {
    const store = useForkReleaseStore.getState();
    store.release("f1", "p");
    store.release("f2", "p");
    useForkReleaseStore.getState().restore("f1");
    expect(useForkReleaseStore.getState().last).toEqual({ threadId: "f2", seq: 2 });
    expect(useForkReleaseStore.getState().released).toEqual({ f2: "p" });
  });

  it("dismiss 只关提示；forget 删掉已删除对话的记录", () => {
    const store = useForkReleaseStore.getState();
    store.release("f", "p");
    useForkReleaseStore.getState().dismiss();
    expect(useForkReleaseStore.getState().released).toEqual({ f: "p" });
    useForkReleaseStore.getState().forget("f");
    expect(useForkReleaseStore.getState().released).toEqual({});
  });

  it("持久化只写 released，不写提示条状态", () => {
    const partialize = useForkReleaseStore.persist.getOptions().partialize;
    useForkReleaseStore.getState().release("f", "p");
    expect(partialize?.(useForkReleaseStore.getState())).toEqual({ released: { f: "p" } });
  });
});

describe("fork 分组展开默认值", () => {
  it("没有记录时，当前对话是子行就展开；有记录按记录", () => {
    expect(isForkGroupOpen(undefined, true)).toBe(true);
    expect(isForkGroupOpen(undefined, false)).toBe(false);
    expect(isForkGroupOpen(false, true)).toBe(false);
  });
});

describe("拖出分组的释放落点", () => {
  function el(rect: Partial<DOMRect>): HTMLElement {
    const box = { left: 0, right: 100, top: 0, bottom: 0, ...rect };
    return { getBoundingClientRect: () => box } as unknown as HTMLElement;
  }

  it("同列且越过上下边界才给落点，落下即释放；在分组内或列外不给", () => {
    const group = el({ top: 50, bottom: 150 });
    const line = el({});
    const release = vi.fn();
    const below = forkReleaseCandidate(group, line, 50, 160, release);
    expect(below?.element).toBe(line);
    below?.drop();
    expect(release).toHaveBeenCalledOnce();
    expect(forkReleaseCandidate(group, line, 50, 40, release)).not.toBeNull();
    expect(forkReleaseCandidate(group, line, 50, 100, release)).toBeNull();
    expect(forkReleaseCandidate(group, line, 200, 160, release)).toBeNull();
    expect(forkReleaseCandidate(null, line, 50, 160, release)).toBeNull();
  });
});
