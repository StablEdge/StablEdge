import { describe, expect, it } from "vitest";
import { dropLineFor, targetIndex } from "./useQueueReorder";

const IDS = ["a", "b", "c"];

describe("targetIndex", () => {
  it("槽位在自身之后时减去自己占的位置", () => {
    expect(targetIndex(IDS, "a", 3)).toBe(2);
    expect(targetIndex(IDS, "a", 2)).toBe(1);
  });

  it("槽位在自身之前时直接用槽位", () => {
    expect(targetIndex(IDS, "c", 0)).toBe(0);
  });

  it("原位或未知 id 返回 null", () => {
    expect(targetIndex(IDS, "b", 1)).toBeNull();
    expect(targetIndex(IDS, "b", 2)).toBeNull();
    expect(targetIndex(IDS, "x", 0)).toBeNull();
  });
});

describe("dropLineFor", () => {
  it("没在拖或落回原位时不画线", () => {
    expect(dropLineFor(IDS, null, 0)).toBeNull();
    expect(dropLineFor(IDS, { id: "b", slot: 1 }, 1)).toBeNull();
    expect(dropLineFor(IDS, { id: "b", slot: 2 }, 2)).toBeNull();
  });

  it("插到某行之前画在该行上沿，插到末尾画在最后一行下沿", () => {
    expect(dropLineFor(IDS, { id: "c", slot: 0 }, 0)).toBe("top");
    expect(dropLineFor(IDS, { id: "c", slot: 0 }, 1)).toBeNull();
    expect(dropLineFor(IDS, { id: "a", slot: 3 }, 2)).toBe("bottom");
  });
});
