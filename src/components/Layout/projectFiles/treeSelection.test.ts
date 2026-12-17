import { describe, expect, it } from "vitest";
import { collectVisibleTreePaths, rangeSelectPaths } from "./treeSelection";

describe("rangeSelectPaths", () => {
  const visible = ["/a", "/a/b", "/a/c", "/d"];

  it("从锚点向下切到目标（含两端）", () => {
    expect(rangeSelectPaths(visible, "/a", "/a/c")).toEqual({
      paths: ["/a", "/a/b", "/a/c"],
      nextAnchor: "/a",
    });
  });

  it("从锚点向上切到目标时仍保持原锚点", () => {
    expect(rangeSelectPaths(visible, "/d", "/a/b")).toEqual({
      paths: ["/a/b", "/a/c", "/d"],
      nextAnchor: "/d",
    });
  });

  it("没有锚点时只选目标并把它当作新锚点", () => {
    expect(rangeSelectPaths(visible, null, "/a/c")).toEqual({
      paths: ["/a/c"],
      nextAnchor: "/a/c",
    });
  });

  it("锚点不在可见列表时退化为单选目标", () => {
    expect(rangeSelectPaths(visible, "/missing", "/d")).toEqual({
      paths: ["/d"],
      nextAnchor: "/d",
    });
  });
});

describe("collectVisibleTreePaths", () => {
  it("容器为空时返回空数组", () => {
    expect(collectVisibleTreePaths(null)).toEqual([]);
  });
});
