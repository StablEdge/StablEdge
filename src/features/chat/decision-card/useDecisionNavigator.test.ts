// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDecisionNavigator } from "./useDecisionNavigator";

type Item = { id: string };
const reveal = vi.fn((_item: Item) => undefined);
const items = (...ids: string[]): Item[] => ids.map((id) => ({ id }));
const revealedIds = () => reveal.mock.calls.map(([item]) => item.id);

function setup(initial: Item[]) {
  return renderHook(({ list }: { list: Item[] }) => useDecisionNavigator(list, reveal), {
    initialProps: { list: initial },
  });
}

beforeEach(() => {
  reveal.mockClear();
});

describe("useDecisionNavigator", () => {
  it("没点过导航时指向第一张，不动对话滚动", () => {
    const { result } = setup(items("a", "b", "c"));
    expect(result.current.current?.id).toBe("a");
    expect(result.current.index).toBe(0);
    expect(result.current.count).toBe(3);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("首次点只定位当前这张，之后前后循环移动", () => {
    const { result } = setup(items("a", "b", "c"));
    act(() => result.current.go(1));
    expect(result.current.current?.id).toBe("a");
    act(() => result.current.go(1));
    expect(result.current.current?.id).toBe("b");
    act(() => result.current.go(-1));
    act(() => result.current.go(-1));
    expect(result.current.current?.id).toBe("c");
    expect(revealedIds()).toEqual(["a", "b", "a", "c"]);
  });

  it("定位当前：不移动光标，只再定位一次", () => {
    const { result } = setup(items("a", "b"));
    act(() => result.current.revealCurrent());
    expect(result.current.current?.id).toBe("a");
    expect(revealedIds()).toEqual(["a"]);
  });

  it("点过导航后，当前那张处理完就自动指向并定位下一张", () => {
    const { result, rerender } = setup(items("a", "b", "c"));
    act(() => result.current.go(1));
    act(() => result.current.go(1));
    expect(result.current.current?.id).toBe("b");
    rerender({ list: items("a", "c") });
    expect(result.current.current?.id).toBe("c");
    expect(result.current.index).toBe(1);
    expect(revealedIds()).toEqual(["a", "b", "c"]);
  });

  it("末尾那张处理完退到新的最后一张；没点过导航时只换指向、不定位", () => {
    const { result, rerender } = setup(items("a", "b"));
    rerender({ list: items("b") });
    expect(result.current.current?.id).toBe("b");
    expect(reveal).not.toHaveBeenCalled();
    rerender({ list: [] });
    expect(result.current.current).toBeNull();
    act(() => result.current.go(1));
    expect(reveal).not.toHaveBeenCalled();
  });

  it("前面插进新卡时光标仍跟着同一张", () => {
    const { result, rerender } = setup(items("b", "c"));
    act(() => result.current.go(1));
    act(() => result.current.go(1));
    expect(result.current.current?.id).toBe("c");
    rerender({ list: items("a", "b", "c") });
    expect(result.current.current?.id).toBe("c");
    expect(result.current.index).toBe(2);
    expect(revealedIds()).toEqual(["b", "c"]);
  });
});
