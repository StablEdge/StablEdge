// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_DROP_FOLDER_ATTR,
  SIDEBAR_DROP_KIND,
  SIDEBAR_DROP_KIND_ATTR,
  SIDEBAR_DROP_MASTER_ATTR,
  SIDEBAR_DROP_WORKSPACE_ATTR,
  resolveSidebarDrop,
  type SidebarDropContext,
} from "./sidebarDropTarget";

const WS = "ws-1";

function zone(kind: string, attrs: Record<string, string>): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute(SIDEBAR_DROP_KIND_ATTR, kind);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  // 真实 DOM 里光标落在标题文字上，要靠 closest 找到落点容器。
  const inner = document.createElement("span");
  el.appendChild(inner);
  document.body.appendChild(el);
  return el;
}

function threadRow(threadId: string): HTMLElement {
  const el = document.createElement("div");
  el.dataset.testid = "sidebar-thread-item";
  el.dataset.threadId = threadId;
  el.appendChild(document.createElement("button"));
  document.body.appendChild(el);
  return el;
}

function pointAt(el: HTMLElement) {
  document.elementFromPoint = vi.fn(() => el.firstElementChild ?? el);
}

function context(overrides: Partial<SidebarDropContext> = {}): SidebarDropContext {
  const folders: Record<string, string> = { "thread-in-f1": "f1", "thread-in-f2": "f2" };
  return {
    workspaceUuid: WS,
    sourceThreadId: "thread-root",
    isProjectThread: (id) => id.startsWith("thread-"),
    folderIdOf: (id) => folders[id] ?? null,
    moveThread: vi.fn(),
    createFolderWith: vi.fn(),
    ...overrides,
  };
}

describe("resolveSidebarDrop", () => {
  const originalElementFromPoint = document.elementFromPoint;
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  it("分组标题：移进该分组", () => {
    const header = zone(SIDEBAR_DROP_KIND.folder, {
      [SIDEBAR_DROP_FOLDER_ATTR]: "f1",
      [SIDEBAR_DROP_WORKSPACE_ATTR]: WS,
    });
    pointAt(header);
    const ctx = context();
    const candidate = resolveSidebarDrop(1, 1, ctx);
    expect(candidate?.element).toBe(header);
    candidate?.drop();
    expect(ctx.moveThread).toHaveBeenCalledWith("thread-root", "f1");
  });

  it("分组标题：已在该组、或属于别的项目时不可放", () => {
    pointAt(
      zone(SIDEBAR_DROP_KIND.folder, {
        [SIDEBAR_DROP_FOLDER_ATTR]: "f1",
        [SIDEBAR_DROP_WORKSPACE_ATTR]: WS,
      }),
    );
    expect(resolveSidebarDrop(1, 1, context({ sourceThreadId: "thread-in-f1" }))).toBeNull();

    pointAt(
      zone(SIDEBAR_DROP_KIND.folder, {
        [SIDEBAR_DROP_FOLDER_ATTR]: "f9",
        [SIDEBAR_DROP_WORKSPACE_ATTR]: "ws-other",
      }),
    );
    expect(resolveSidebarDrop(1, 1, context())).toBeNull();
  });

  it("项目标题：组内对话移回根层，根层对话不可放", () => {
    const header = zone(SIDEBAR_DROP_KIND.root, { [SIDEBAR_DROP_WORKSPACE_ATTR]: WS });
    pointAt(header);
    expect(resolveSidebarDrop(1, 1, context())).toBeNull();

    const ctx = context({ sourceThreadId: "thread-in-f1" });
    resolveSidebarDrop(1, 1, ctx)?.drop();
    expect(ctx.moveThread).toHaveBeenCalledWith("thread-in-f1", null);
  });

  it("另一条对话：对方在组里就移进对方的组，同组不可放", () => {
    pointAt(threadRow("thread-in-f2"));
    const ctx = context({ sourceThreadId: "thread-in-f1" });
    resolveSidebarDrop(1, 1, ctx)?.drop();
    expect(ctx.moveThread).toHaveBeenCalledWith("thread-in-f1", "f2");
    expect(ctx.createFolderWith).not.toHaveBeenCalled();

    expect(resolveSidebarDrop(1, 1, context({ sourceThreadId: "thread-in-f2" }))).toBeNull();
  });

  it("另一条对话：双方都在根层就弹窗新建分组；自己和别的项目的对话不算", () => {
    pointAt(threadRow("thread-other-root"));
    const ctx = context();
    resolveSidebarDrop(1, 1, ctx)?.drop();
    expect(ctx.createFolderWith).toHaveBeenCalledWith("thread-root", "thread-other-root");

    pointAt(threadRow("thread-root"));
    expect(resolveSidebarDrop(1, 1, context())).toBeNull();

    // 规格变更（用户 11-21 选方案 A），不是放宽：别的项目的对话不再建组 / 移组，
    // 而是「设为协作对话」；不建组、不移组这一半照旧断言。
    pointAt(threadRow("foreign-1"));
    const linkThread = vi.fn();
    const foreign = context({ linkThread, canLinkTo: () => true });
    resolveSidebarDrop(1, 1, foreign)?.drop();
    expect(linkThread).toHaveBeenCalledWith("thread-root", "foreign-1");
    expect(foreign.createFolderWith).not.toHaveBeenCalled();
    expect(foreign.moveThread).not.toHaveBeenCalled();
  });

  it("空白处不可放", () => {
    const blank = document.createElement("div");
    document.body.appendChild(blank);
    pointAt(blank);
    expect(resolveSidebarDrop(1, 1, context())).toBeNull();
  });
});

describe("resolveSidebarDrop 跨项目设为协作对话", () => {
  const originalElementFromPoint = document.elementFromPoint;
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  const linking = (overrides: Partial<SidebarDropContext> = {}) =>
    context({ linkThread: vi.fn(), canLinkTo: vi.fn(() => true), ...overrides });

  it("跨项目、单选、canLinkTo 通过：松手调用 linkThread，不建组不移组", () => {
    const row = threadRow("foreign-1");
    pointAt(row);
    const ctx = linking();
    const candidate = resolveSidebarDrop(1, 1, ctx);
    expect(candidate?.element).toBe(row);
    expect(ctx.canLinkTo).toHaveBeenCalledWith("thread-root", "foreign-1");
    candidate?.drop();
    expect(ctx.linkThread).toHaveBeenCalledWith("thread-root", "foreign-1");
    expect(ctx.createFolderWith).not.toHaveBeenCalled();
    expect(ctx.moveThread).not.toHaveBeenCalled();
  });

  it("canLinkTo 不通过（层级 / 上限 / 自身）或没注入回调：不可放", () => {
    pointAt(threadRow("foreign-1"));
    const ctx = linking({ canLinkTo: () => false });
    expect(resolveSidebarDrop(1, 1, ctx)).toBeNull();
    expect(ctx.linkThread).not.toHaveBeenCalled();

    expect(resolveSidebarDrop(1, 1, context({ canLinkTo: () => true }))).toBeNull();
    expect(resolveSidebarDrop(1, 1, context({ linkThread: vi.fn() }))).toBeNull();
  });

  it("多选拖到别的项目的对话或主从组标题：不可放", () => {
    const batch = linking({ sourceThreadIds: ["thread-root", "thread-in-f2"] });
    pointAt(threadRow("foreign-1"));
    expect(resolveSidebarDrop(1, 1, batch)).toBeNull();

    pointAt(zone(SIDEBAR_DROP_KIND.link, { [SIDEBAR_DROP_MASTER_ATTR]: "foreign-master" }));
    expect(resolveSidebarDrop(1, 1, batch)).toBeNull();
    expect(batch.linkThread).not.toHaveBeenCalled();
  });

  it("主从组标题（link 落点）：不看项目，松手设为该主对话的协作对话", () => {
    const header = zone(SIDEBAR_DROP_KIND.link, { [SIDEBAR_DROP_MASTER_ATTR]: "foreign-master" });
    pointAt(header);
    const ctx = linking();
    const candidate = resolveSidebarDrop(1, 1, ctx);
    expect(candidate?.element).toBe(header);
    candidate?.drop();
    expect(ctx.linkThread).toHaveBeenCalledWith("thread-root", "foreign-master");

    expect(resolveSidebarDrop(1, 1, linking({ canLinkTo: () => false }))).toBeNull();
  });

  it("回归：同项目根层拖到根层仍弹窗建组，不走 linkThread", () => {
    pointAt(threadRow("thread-other-root"));
    const ctx = linking();
    resolveSidebarDrop(1, 1, ctx)?.drop();
    expect(ctx.createFolderWith).toHaveBeenCalledWith("thread-root", "thread-other-root");
    expect(ctx.canLinkTo).not.toHaveBeenCalled();
    expect(ctx.linkThread).not.toHaveBeenCalled();
  });
});

describe("resolveSidebarDrop 多选整批", () => {
  const originalElementFromPoint = document.elementFromPoint;
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.elementFromPoint = originalElementFromPoint;
  });

  const batch = (overrides: Partial<SidebarDropContext> = {}) =>
    context({ sourceThreadIds: ["thread-root", "thread-in-f2"], ...overrides });

  it("分组标题：整批移进该分组", () => {
    const header = zone(SIDEBAR_DROP_KIND.folder, {
      [SIDEBAR_DROP_FOLDER_ATTR]: "f1",
      [SIDEBAR_DROP_WORKSPACE_ATTR]: WS,
    });
    pointAt(header);
    const ctx = batch();
    resolveSidebarDrop(1, 1, ctx)?.drop();
    expect(ctx.moveThread).toHaveBeenCalledWith("thread-root", "f1");
    expect(ctx.moveThread).toHaveBeenCalledWith("thread-in-f2", "f1");
  });

  it("整批都已在目标分组里：不可放", () => {
    const header = zone(SIDEBAR_DROP_KIND.folder, {
      [SIDEBAR_DROP_FOLDER_ATTR]: "f2",
      [SIDEBAR_DROP_WORKSPACE_ATTR]: WS,
    });
    pointAt(header);
    const ctx = batch({
      sourceThreadId: "thread-a",
      sourceThreadIds: ["thread-a", "thread-b"],
      folderIdOf: () => "f2",
    });
    expect(resolveSidebarDrop(1, 1, ctx)).toBeNull();
  });

  it("落在选区自己的行上不可放；落在根层对话上整批连同对方弹窗建组", () => {
    pointAt(threadRow("thread-in-f2"));
    expect(resolveSidebarDrop(1, 1, batch())).toBeNull();

    document.body.innerHTML = "";
    pointAt(threadRow("thread-other-root"));
    const createFolderWithMany = vi.fn();
    const ctx = batch({ createFolderWithMany });
    resolveSidebarDrop(1, 1, ctx)?.drop();
    expect(createFolderWithMany).toHaveBeenCalledWith([
      "thread-root",
      "thread-in-f2",
      "thread-other-root",
    ]);
    expect(ctx.createFolderWith).not.toHaveBeenCalled();
  });
});
