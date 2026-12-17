import { beforeEach, describe, expect, it, vi } from "vitest";
import { findSegmentById, memoBySegments, resetSegmentLookupForTest } from "./segmentLookup";

const seg = (id: string) => ({ id });

describe("findSegmentById", () => {
  beforeEach(() => resetSegmentLookupForTest());

  it("与 find 结果一致：命中、未命中、空输入", () => {
    const list = [seg("a"), seg("b"), seg("c")];
    expect(findSegmentById(list, "b")).toBe(list[1]);
    expect(findSegmentById(list, "x")).toBeUndefined();
    expect(findSegmentById(undefined, "a")).toBeUndefined();
    expect(findSegmentById(list, null)).toBeUndefined();
    expect(findSegmentById(list, "")).toBeUndefined();
  });

  it("新数组按下标替换或尾部追加后仍能找到最新的那一份", () => {
    const first = [seg("a"), seg("b")];
    expect(findSegmentById(first, "b")).toBe(first[1]);
    const replaced = [first[0], { id: "b", v: 2 }, seg("c")];
    expect(findSegmentById(replaced, "b")).toBe(replaced[1]);
    expect(findSegmentById(replaced, "c")).toBe(replaced[2]);
  });

  it("中间删段、重排后下标对不上时退回扫描", () => {
    const first = [seg("a"), seg("b"), seg("c")];
    expect(findSegmentById(first, "c")).toBe(first[2]);
    const shifted = [first[0], first[2]];
    expect(findSegmentById(shifted, "c")).toBe(shifted[1]);
    const reordered = [shifted[1], shifted[0]];
    expect(findSegmentById(reordered, "c")).toBe(reordered[0]);
  });

  it("同一段在两个数组里下标不同时，两边都命中提示而不互相覆盖", () => {
    const page = [seg("x"), seg("p")];
    const full = [seg("1"), seg("2"), seg("3"), page[1]];
    expect(findSegmentById(page, "p")).toBe(page[1]);
    expect(findSegmentById(full, "p")).toBe(full[3]);
    // 第二轮：两边都靠提示命中（整条扫描会读到前面的段；把前面的段换成会抛错的 getter 来验证）
    const trap = {
      get id(): string {
        throw new Error("scanned");
      },
    };
    const pageTrapped = [trap, page[1]];
    const fullTrapped = [trap, trap, trap, full[3]];
    expect(findSegmentById(pageTrapped, "p")).toBe(page[1]);
    expect(findSegmentById(fullTrapped, "p")).toBe(full[3]);
  });

  it("某数组里找不到的 id 不重复扫描；换了数组后能找到新追加的段", () => {
    const first = [seg("a")];
    expect(findSegmentById(first, "z")).toBeUndefined();
    expect(findSegmentById(first, "z")).toBeUndefined();
    const appended = [...first, seg("z")];
    expect(findSegmentById(appended, "z")).toBe(appended[1]);
  });
});

describe("memoBySegments", () => {
  it("同一数组引用只算一次，换数组重算", () => {
    const compute = vi.fn((list: readonly { id: string }[]) => list.length);
    const memo = memoBySegments(compute);
    const list = [seg("a")];
    expect(memo(list)).toBe(1);
    expect(memo(list)).toBe(1);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(memo([...list, seg("b")])).toBe(2);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("结果为 null / false 也缓存", () => {
    const compute = vi.fn(() => null);
    const memo = memoBySegments(compute);
    const list: { id: string }[] = [];
    memo(list);
    memo(list);
    expect(compute).toHaveBeenCalledTimes(1);
  });
});
