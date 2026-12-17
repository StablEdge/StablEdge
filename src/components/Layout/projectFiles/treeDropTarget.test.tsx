import { afterEach, describe, expect, it } from "vitest";
import {
  TREE_DIR_PATH_ATTR,
  TREE_LIST_ATTR,
  dropHiliteElement,
  resolveOsDropTarget,
} from "./treeDropTarget";

function mountTree() {
  const panel = document.createElement("div");
  const list = document.createElement("div");
  list.setAttribute(TREE_LIST_ATTR, "");
  const folder = document.createElement("div");
  folder.setAttribute(TREE_DIR_PATH_ATTR, "/home/wna/src");
  const row = document.createElement("button");
  row.setAttribute(TREE_DIR_PATH_ATTR, "/home/wna/src");
  const file = document.createElement("button");
  file.setAttribute("data-tree-path", "/home/wna/src/a.ts");
  folder.append(row, file);
  list.append(folder);
  panel.append(list);
  document.body.append(panel);
  return { panel, list, folder, row, file };
}

describe("resolveOsDropTarget", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("命中文件夹行时落点与高亮都是该行", () => {
    const { panel, row } = mountTree();
    expect(resolveOsDropTarget(row, panel, "/home/wna")).toEqual({
      destDir: "/home/wna/src",
      hiliteEl: row,
    });
  });

  it("命中文件夹内的文件时落点是父目录，高亮父目录行而不是整块子树", () => {
    const { panel, folder, row, file } = mountTree();
    expect(resolveOsDropTarget(file, panel, "/home/wna")).toEqual({
      destDir: "/home/wna/src",
      hiliteEl: row,
    });
    expect(dropHiliteElement(folder, null)).toBe(row);
  });

  it("命中列表空白处时回退到根目录并高亮列表容器", () => {
    const { panel, list } = mountTree();
    expect(resolveOsDropTarget(list, panel, "/home/wna")).toEqual({
      destDir: "/home/wna",
      hiliteEl: list,
    });
  });

  it("命中不在面板内时返回 null", () => {
    const { panel } = mountTree();
    const outside = document.createElement("div");
    document.body.append(outside);
    expect(resolveOsDropTarget(outside, panel, "/home/wna")).toBeNull();
  });
});
