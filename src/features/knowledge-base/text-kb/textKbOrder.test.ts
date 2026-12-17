import { beforeEach, describe, expect, it, vi } from "vitest";

const tree = vi.hoisted(() => vi.fn());
vi.mock("../../../api/storageDocumentsApi", () => ({ getKnowledgeTree: tree }));

import {
  compareCodePoints,
  loadSiblingOrder,
  orderSiblings,
  siblingOrderFromTree,
} from "./textKbOrder";

const item = (uuid: string, name: string, isDir = false) => ({ uuid, name, is_dir: isDir });

describe("compareCodePoints", () => {
  it("按 Unicode 码点比较，不是 UTF-16 码元也不是自然排序", () => {
    // U+FF61 在 UTF-16 里大于代理对首码元 0xD83D，按码点却小于 U+1F600。
    expect(compareCodePoints("\uFF61", "😀")).toBeLessThan(0);
    expect(compareCodePoints("10", "9")).toBeLessThan(0);
    expect(compareCodePoints("A", "a")).toBeLessThan(0);
    expect(compareCodePoints("ab", "a")).toBeGreaterThan(0);
    expect(compareCodePoints("同", "同")).toBe(0);
  });
});

describe("orderSiblings", () => {
  it("树里出现的按树顺序在前；其余目录在前、名称码点、uuid 兜底", () => {
    const items = [
      item("u-3", "b"),
      item("u-2", "a"),
      item("u-1", "z"),
      item("u-5", "a"),
      item("u-4", "目录", true),
    ];
    const order = new Map([
      ["u-1", 0],
      ["u-3", 1],
    ]);
    expect(orderSiblings(items, order).map((x) => x.uuid)).toEqual([
      "u-1",
      "u-3",
      "u-4",
      "u-2",
      "u-5",
    ]);
  });

  it("不修改传入数组", () => {
    const items = [item("b", "b"), item("a", "a")];
    orderSiblings(items, new Map());
    expect(items.map((x) => x.uuid)).toEqual(["b", "a"]);
  });
});

describe("siblingOrderFromTree", () => {
  it("取根节点的直接子节点顺序", () => {
    const order = siblingOrderFromTree({
      items: [{ object_uuid: "root", children: [{ object_uuid: "x" }, { object_uuid: "y" }] }],
    });
    expect([...order]).toEqual([
      ["x", 0],
      ["y", 1],
    ]);
  });

  it.each([null, {}, { items: [] }, { items: [{}] }, { items: [{ children: [42] }] }])(
    "形状不对时返回空表：%o",
    (value) => {
      expect(siblingOrderFromTree(value).size).toBe(0);
    },
  );
});

describe("loadSiblingOrder", () => {
  beforeEach(() => {
    tree.mockReset();
  });

  it("按目录取 op=tree", async () => {
    tree.mockResolvedValue({ items: [{ children: [{ object_uuid: "k" }] }] });
    await expect(loadSiblingOrder("parent")).resolves.toEqual(new Map([["k", 0]]));
    expect(tree).toHaveBeenCalledWith("parent");
  });

  it("失败时退回空表，不影响列表", async () => {
    tree.mockRejectedValue(new Error("offline"));
    await expect(loadSiblingOrder("parent")).resolves.toEqual(new Map());
  });
});
