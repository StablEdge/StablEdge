import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({
  threads: [] as Array<{ id: string; workspaceUuid?: string; isPinned?: boolean }>,
  pinCalls: [] as Array<[string, boolean]>,
  calls: [] as string[],
}));
const ws = vi.hoisted(() => ({
  list: [] as Array<{ uuid: string; name: string; is_pinned: boolean; kind: string }>,
  pinCalls: [] as Array<[string, boolean]>,
  calls: [] as string[],
  converted: null as null | Array<{ path: string; name: string; role_description: string }>,
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => ({
      threads: chat.threads,
      toggleThreadPin: async (id: string, pinned: boolean) => {
        chat.pinCalls.push([id, pinned]);
      },
      renameThread: async (id: string, title: string) => {
        chat.calls.push(`rename ${id} ${title}`);
      },
      deleteThread: async (id: string) => {
        chat.calls.push(`delete ${id}`);
      },
    }),
  },
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({
      state: { workspaces: ws.list },
      setProjectPinned: async (uuid: string, pinned: boolean) => {
        ws.pinCalls.push([uuid, pinned]);
      },
      renameProject: async (uuid: string, name: string) => {
        ws.calls.push(`rename ${uuid} ${name}`);
      },
      deleteProject: async (uuid: string) => {
        ws.calls.push(`delete ${uuid}`);
      },
      detectNestedGit: async () => ({
        workspace_path: "/src/proj",
        can_convert: true,
        reason: null,
        candidates: [
          { path: "/src/proj", name: "proj", is_workspace_root: true },
          { path: "/src/proj/api", name: "api", is_workspace_root: false },
          { path: "/src/proj/web", name: "web", is_workspace_root: false },
        ],
      }),
      convertToComposite: async (_uuid: string, members: typeof ws.converted) => {
        ws.converted = members;
      },
    }),
  },
}));
vi.mock("./bridgeView", () => ({
  findThread: (id: string) => chat.threads.find((thread) => thread.id === id),
}));
vi.mock("./bridgeSend", () => ({
  forkWhole: async (id: string, worktree: boolean) => ({
    ok: true,
    body: { conversation_id: `${id}-fork${worktree ? "-wt" : ""}` },
  }),
}));

import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import {
  changedProjects,
  currentProjects,
  handleProjects,
  PROJECT_TYPES,
  resetOrganizeForTest,
} from "./bridgeProjects";

const folder = (id: string, pinned = false) => ({
  id,
  name: id.toUpperCase(),
  icon: "rocket" as const,
  color: "info" as const,
  pinned,
});

beforeEach(() => {
  resetOrganizeForTest();
  chat.threads = [{ id: "t1", workspaceUuid: "w1" }, { id: "g1" }];
  chat.pinCalls = [];
  chat.calls = [];
  ws.list = [{ uuid: "w1", name: "Proj", is_pinned: true, kind: "local" }];
  ws.pinCalls = [];
  ws.calls = [];
  ws.converted = null;
  // 分组镜像当作已从宿主拉过：`currentProjects` 里的 `ensureLoaded` 直接返回，不碰宿主。
  useSidebarFolderStore.setState({
    foldersByWorkspace: { w1: [folder("f1"), folder("f2", true)] },
    folderIdByThread: {},
    loaded: true,
  });
});

describe("projects", () => {
  it("carries pin state and folders, and reports changes once", () => {
    expect(currentProjects()).toEqual([
      {
        id: "w1",
        name: "Proj",
        count: 1,
        kind: "local",
        pinned: true,
        folders: [folder("f1"), folder("f2", true)],
      },
    ]);
    expect(changedProjects()).toBeNull();
    // 宿主改了分组、镜像随 `folders_changed` 重读后：只报一次变化。
    useSidebarFolderStore.setState({
      foldersByWorkspace: { w1: [folder("f1", true), folder("f2", true)] },
    });
    expect(changedProjects()?.[0].folders[0].pinned).toBe(true);
    expect(changedProjects()).toBeNull();
  });

  it("leaves folder frames to the host", () => {
    for (const type of ["folder.create", "folder.rename", "folder.pin", "folder.delete"]) {
      expect(PROJECT_TYPES.has(type)).toBe(false);
    }
    expect(PROJECT_TYPES.has("conversation.move")).toBe(false);
    expect(PROJECT_TYPES.has("project.rename")).toBe(true);
  });
});

describe("project frames", () => {
  it("pins conversations and projects through the desktop actions", async () => {
    expect(
      await handleProjects("conversation.pin", { conversation_id: "t1", pinned: true }),
    ).toEqual({
      ok: true,
    });
    expect(chat.pinCalls).toEqual([["t1", true]]);
    // 已是这个状态：不再调用。
    await handleProjects("conversation.pin", { conversation_id: "t1", pinned: false });
    expect(chat.pinCalls).toHaveLength(1);
    expect(
      (await handleProjects("conversation.pin", { conversation_id: "x", pinned: true })).ok,
    ).toBe(false);
    expect((await handleProjects("project.pin", { project_id: "w1", pinned: false })).ok).toBe(
      true,
    );
    expect(ws.pinCalls).toEqual([["w1", false]]);
    expect((await handleProjects("project.pin", { project_id: "w9", pinned: true })).ok).toBe(
      false,
    );
  });

  it("renames and deletes conversations and projects like the sidebar", async () => {
    expect(
      (await handleProjects("conversation.rename", { conversation_id: "t1", title: "  " })).ok,
    ).toBe(false);
    await handleProjects("conversation.rename", { conversation_id: "t1", title: " 新名字 " });
    await handleProjects("conversation.delete", { conversation_id: "g1" });
    expect(chat.calls).toEqual(["rename t1 新名字", "delete g1"]);
    await handleProjects("project.rename", { project_id: "w1", name: "P2" });
    await handleProjects("project.delete", { project_id: "w1" });
    expect(ws.calls).toEqual(["rename w1 P2", "delete w1"]);
    expect(chat.calls.at(-1)).toBe("delete t1");
    expect(useSidebarFolderStore.getState().foldersByWorkspace.w1).toBeUndefined();
    expect(await handleProjects("conversation.fork_worktree", { conversation_id: "t1" })).toEqual({
      ok: true,
      body: { conversation_id: "t1-fork-wt" },
    });
  });

  it("converts to a coordination group with relative member ids", async () => {
    const listed = await handleProjects("project.convert_candidates", { project_id: "w1" });
    expect((listed as unknown as { body: { candidates: unknown } }).body.candidates).toEqual([
      { id: ".", name: "proj", is_root: true },
      { id: "api", name: "api", is_root: false },
      { id: "web", name: "web", is_root: false },
    ]);
    const one = await handleProjects("project.convert_coordination", {
      project_id: "w1",
      members: [{ id: "api" }],
    });
    expect(one).toMatchObject({ ok: false, code: "bad_request" });
    expect(
      (
        await handleProjects("project.convert_coordination", {
          project_id: "w1",
          members: [{ id: "x" }, { id: "api" }],
        })
      ).ok,
    ).toBe(false);
    await handleProjects("project.convert_coordination", {
      project_id: "w1",
      members: [{ id: "api", role: " 后端 " }, { id: "web" }],
    });
    expect(ws.converted).toEqual([
      { path: "/src/proj/api", name: "api", role_description: "后端" },
      { path: "/src/proj/web", name: "web", role_description: "" },
    ]);
    ws.list[0].kind = "ssh";
    expect((await handleProjects("project.convert_candidates", { project_id: "w1" })).ok).toBe(
      false,
    );
  });
});
