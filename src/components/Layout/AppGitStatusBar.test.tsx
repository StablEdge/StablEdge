import { render, screen } from "@testing-library/react";
import { create } from "zustand";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGitStore } from "../../stores/gitStore";
import { AppGitStatusBar } from "./AppGitStatusBar";

const editorMock = vi.hoisted(() => ({
  activeKey: null as string | null,
}));

const workspaceMock = vi.hoisted(() => {
  const store = {
    state: { active_workspace: null, projects_home: null } as {
      active_workspace: { path: string; kind: string; uuid?: string; name?: string } | null;
      projects_home: string | null;
    },
    compositeMembers: {} as Record<string, { path: string; kind?: string; name?: string }[]>,
    load: vi.fn(),
    loadCompositeMembers: vi.fn(),
  };
  const useWorkspaceStore = Object.assign(
    (selector: (state: typeof store) => unknown) => selector(store),
    { getState: () => store },
  );
  return { store, useWorkspaceStore };
});

vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      key === "files.status.compositeRepos"
        ? `repos:${opts?.count}`
        : key === "files.status.repoCount"
          ? `count:${opts?.count}`
          : key,
  }),
}));

function snap(root: string, branch: string | null, userName: string | null, isRepo = true) {
  return {
    memberRoot: root,
    changedByPath: {},
    repoRoot: isRepo ? root : null,
    isRepo,
    branch,
    userName,
    hasRemote: false,
    tracking: null,
    headShort: null,
    headCommit: null,
    changes: [],
    operation: "none" as const,
    externalOp: null,
    conflicts: [],
    remotes: [],
    unavailableReason: null,
    version: 1,
  };
}

vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: workspaceMock.useWorkspaceStore,
}));

vi.mock("../../stores/editorStore", () => ({
  useEditorStore: (selector: (state: { activeKey: string | null }) => unknown) =>
    selector(editorMock),
}));

beforeEach(() => {
  workspaceMock.store.state = { active_workspace: null, projects_home: null };
  workspaceMock.store.compositeMembers = {};
  workspaceMock.store.load.mockClear();
  workspaceMock.store.loadCompositeMembers.mockClear();
  editorMock.activeKey = null;
  useGitStore.setState({
    isRepo: false,
    branch: null,
    userName: null,
    byMember: {},
    changedByPath: {},
    lastRoot: null,
    hasRemote: false,
    unavailableReason: null,
    version: 0,
  });
});

describe("AppGitStatusBar", () => {
  it("always reserves the window-level status bar height", () => {
    const { container } = render(<AppGitStatusBar />);
    expect(container.querySelector("[data-app-git-status]")).toHaveClass("h-[22px]", "shrink-0");
  });

  it("shows the active branch and effective Git user for a repository", () => {
    workspaceMock.store.state = { active_workspace: null, projects_home: "D:\\Projects" };
    vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();
    useGitStore.setState({
      byMember: { "d:/projects": snap("D:\\Projects", "feature/status-bar", "Ada Lovelace") },
    });

    render(<AppGitStatusBar />);

    expect(screen.getByText("feature/status-bar")).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
  });

  it("依次显示项目、分支、用户", () => {
    workspaceMock.store.state = {
      active_workspace: { path: "D:\\proj", kind: "local", name: "stabledge" },
      projects_home: null,
    };
    vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();
    useGitStore.setState({ byMember: { "d:/proj": snap("D:\\proj", "main", "Ada") } });

    const { container } = render(<AppGitStatusBar />);

    expect(container.querySelector("[data-app-git-status]")?.textContent).toBe("stabledgemainAda");
  });

  describe("一个项目下有多个仓库", () => {
    beforeEach(() => {
      workspaceMock.store.state = {
        active_workspace: { path: "D:\\proj", kind: "local", name: "stabledge" },
        projects_home: null,
      };
      vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();
      useGitStore.setState({
        byMember: {
          "d:/proj": snap("D:\\proj", null, null, false),
          "d:/proj/web": snap("D:\\proj\\web", "main", "Ada"),
          "d:/proj/api": snap("D:\\proj\\api", "dev", "Bob"),
          "d:/other": snap("D:\\other", "x", "Eve"),
        },
      });
    });

    it("没打开文件时只显示本项目的仓库数量", () => {
      render(<AppGitStatusBar />);
      expect(screen.getByText("stabledge")).toBeInTheDocument();
      expect(screen.getByText("count:2")).toBeInTheDocument();
      expect(screen.queryByText("main")).not.toBeInTheDocument();
    });

    it("打开文件时显示它所在的子仓库、分支和用户", () => {
      editorMock.activeKey = "D:\\proj\\api\\src\\main.rs";
      const { container } = render(<AppGitStatusBar />);
      expect(container.querySelector("[data-app-git-status]")?.textContent).toBe(
        "stabledge / apidevBob",
      );
    });

    it("打开不属于任何子仓库的文件时回到数量摘要", () => {
      editorMock.activeKey = "D:\\proj\\README.md";
      render(<AppGitStatusBar />);
      expect(screen.getByText("count:2")).toBeInTheDocument();
    });
  });

  it("不是 Git 仓库时仍显示项目名", () => {
    workspaceMock.store.state = {
      active_workspace: { path: "D:\\plain", kind: "local", name: "plain" },
      projects_home: null,
    };
    vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();

    render(<AppGitStatusBar />);

    expect(screen.getByText("plain")).toBeInTheDocument();
    expect(screen.queryByText("files.status.gitDetached")).not.toBeInTheDocument();
  });

  describe("项目还不是仓库", () => {
    beforeEach(() => {
      workspaceMock.store.state = {
        active_workspace: { path: "D:\\plain", kind: "local", name: "plain" },
        projects_home: null,
      };
      vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();
    });

    it("只显示「启用版本管理」，不显示分支、同步入口", () => {
      useGitStore.setState({ byMember: { "d:/plain": snap("D:\\plain", null, null, false) } });
      render(<AppGitStatusBar />);
      expect(screen.getByTestId("git-enable-repo")).toHaveTextContent("gitActions.enableRepo");
      expect(screen.queryByTestId("git-sync")).not.toBeInTheDocument();
      expect(screen.queryByTestId("git-fetch")).not.toBeInTheDocument();
    });

    it("本机没有 git 时不提供启用入口", () => {
      useGitStore.setState({
        byMember: {
          "d:/plain": {
            ...snap("D:\\plain", null, null, false),
            unavailableReason: "git_not_found",
          },
        },
      });
      render(<AppGitStatusBar />);
      expect(screen.queryByTestId("git-enable-repo")).not.toBeInTheDocument();
    });

    it("目录里已有子仓库时只显示仓库数量", () => {
      useGitStore.setState({
        byMember: {
          "d:/plain": snap("D:\\plain", null, null, false),
          "d:/plain/api": snap("D:\\plain\\api", "dev", "Bob"),
        },
      });
      render(<AppGitStatusBar />);
      expect(screen.getByText("count:1")).toBeInTheDocument();
      expect(screen.queryByTestId("git-enable-repo")).not.toBeInTheDocument();
    });
  });

  it("文件工作区未挂载时也会按当前项目刷新真实 Git 状态", () => {
    workspaceMock.store.state = {
      active_workspace: { path: "D:\\workspace", kind: "local" },
      projects_home: null,
    };
    const refresh = vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();

    render(<AppGitStatusBar />);

    expect(refresh).toHaveBeenCalledWith("D:\\workspace");
    refresh.mockRestore();
  });

  it("does not invent one Git identity for a non-repository context", () => {
    const { container } = render(<AppGitStatusBar />);
    expect(container.querySelector("[data-app-git-status]")).toBeEmptyDOMElement();
  });

  it("联调组未打开文件时只显示仓库数量，不伪造统一分支", () => {
    workspaceMock.store.state = {
      active_workspace: { path: "D:\\ws", kind: "composite", uuid: "g1" },
      projects_home: null,
    };
    workspaceMock.store.compositeMembers = {
      g1: [
        { path: "D:\\ws\\a", kind: "local" },
        { path: "D:\\ws\\b", kind: "local" },
      ],
    };
    const refresh = vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();
    useGitStore.setState({
      isRepo: true,
      branch: "main",
      userName: "Ada",
      byMember: {
        "d:/ws/a": snap("D:\\ws\\a", "main", "Ada"),
        "d:/ws/b": snap("D:\\ws\\b", "dev", "Bob"),
      },
    });

    render(<AppGitStatusBar />);

    expect(screen.getByText("repos:2")).toBeInTheDocument();
    expect(screen.queryByText("main")).not.toBeInTheDocument();
    expect(screen.queryByText("dev")).not.toBeInTheDocument();
    expect(refresh).toHaveBeenCalledWith();
    refresh.mockRestore();
  });

  it("联调组打开文件时展示所属成员分支", () => {
    workspaceMock.store.state = {
      active_workspace: { path: "D:\\ws", kind: "composite", uuid: "g1", name: "group" },
      projects_home: null,
    };
    workspaceMock.store.compositeMembers = {
      g1: [
        { path: "D:\\ws\\a", kind: "local", name: "frontend" },
        { path: "D:\\ws\\b", kind: "local", name: "backend" },
      ],
    };
    editorMock.activeKey = "D:\\ws\\b\\src.ts";
    vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue();
    useGitStore.setState({
      isRepo: true,
      branch: "main",
      byMember: {
        "d:/ws/a": snap("D:\\ws\\a", "main", "Ada"),
        "d:/ws/b": snap("D:\\ws\\b", "dev", "Bob"),
      },
    });

    render(<AppGitStatusBar />);

    expect(screen.getByText("backend")).toBeInTheDocument();
    expect(screen.queryByText("group")).not.toBeInTheDocument();
    expect(screen.getByText("dev")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.queryByText("main")).not.toBeInTheDocument();
    expect(screen.queryByText("repos:2")).not.toBeInTheDocument();
  });
});

describe("AppGitStatusBar Zustand selector stability", () => {
  it("empty members fallback stays referentially stable across renders", () => {
    const EMPTY: { path: string }[] = [];
    const useProbeStore = create<{ members: Record<string, { path: string }[]> }>(() => ({
      members: {},
    }));
    let renders = 0;
    function Probe() {
      renders += 1;
      useProbeStore((state) => state.members.missing ?? EMPTY);
      if (renders > 30) throw new Error("unstable empty-array selector caused an update loop");
      return null;
    }
    render(<Probe />);
    expect(renders).toBeLessThan(5);
  });
});
