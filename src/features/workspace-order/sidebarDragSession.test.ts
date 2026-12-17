// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_DROP_KIND,
  SIDEBAR_DROP_KIND_ATTR,
  SIDEBAR_DROP_WORKSPACE_ATTR,
  resolveSidebarDrop,
} from "../chat/sidebarFolders/sidebarDropTarget";
import { SIDEBAR_DRAG_KIND } from "./constants";
import {
  activeSidebarDrag,
  claimSidebarDrag,
  isOtherSidebarDragActive,
} from "./sidebarDragSession";

describe("sidebarDragSession", () => {
  it("登记 / 释放，另一种拖拽在途可被识别", () => {
    expect(activeSidebarDrag()).toBeNull();
    const release = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
    expect(isOtherSidebarDragActive(SIDEBAR_DRAG_KIND.workspaceSort)).toBe(true);
    expect(isOtherSidebarDragActive(SIDEBAR_DRAG_KIND.thread)).toBe(false);
    release();
    expect(activeSidebarDrag()).toBeNull();
    expect(isOtherSidebarDragActive(SIDEBAR_DRAG_KIND.workspaceSort)).toBe(false);
  });

  it("后开始的拖拽覆盖先前的；旧的释放不会清掉新的", () => {
    const releaseOld = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
    const releaseNew = claimSidebarDrag(SIDEBAR_DRAG_KIND.workspaceSort);
    releaseOld();
    expect(activeSidebarDrag()).toBe(SIDEBAR_DRAG_KIND.workspaceSort);
    releaseNew();
    expect(activeSidebarDrag()).toBeNull();
  });
});

describe("排序拖拽在途时对话落点不生效", () => {
  const originalElementFromPoint = document.elementFromPoint;
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
    document.body.innerHTML = "";
  });

  function rootZone(): HTMLElement {
    const el = document.createElement("div");
    el.setAttribute(SIDEBAR_DROP_KIND_ATTR, SIDEBAR_DROP_KIND.root);
    el.setAttribute(SIDEBAR_DROP_WORKSPACE_ATTR, "ws-1");
    document.body.appendChild(el);
    document.elementFromPoint = vi.fn(() => el);
    return el;
  }

  const ctx = {
    workspaceUuid: "ws-1",
    sourceThreadId: "thread-in-f1",
    isProjectThread: () => true,
    folderIdOf: () => "f1",
    moveThread: vi.fn(),
    createFolderWith: vi.fn(),
  };

  it("无排序时项目标题是「移回根层」落点；排序在途时不可放", () => {
    const zone = rootZone();
    expect(resolveSidebarDrop(1, 1, ctx)?.element).toBe(zone);
    const release = claimSidebarDrag(SIDEBAR_DRAG_KIND.workspaceSort);
    expect(resolveSidebarDrop(1, 1, ctx)).toBeNull();
    release();
  });

  it("对话拖拽自己在途时落点照常", () => {
    const zone = rootZone();
    const release = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
    expect(resolveSidebarDrop(1, 1, ctx)?.element).toBe(zone);
    release();
  });
});
