// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useMemo } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry } from "../../../generated/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));

import {
  createWorkspaceTreeCache,
  type WorkspaceTreeCache,
} from "../../../features/workspace-cache";
import { FileTreeProvider, type FileTreeContextValue } from "./FileTreeContext";
import { FileTreeChildren } from "./FileTreeNode";
import { useRootDirChildren } from "./useRootDirChildren";

type Disk = Record<string, DirEntry[]>;
const f = (path: string): DirEntry => ({
  name: path.split("/").pop() ?? path,
  path,
  is_dir: false,
});
const d = (path: string): DirEntry => ({ name: path.split("/").pop() ?? path, path, is_dir: true });

let disk: Disk = {};
/** 未放行的读盘请求：path → resolve；用来观察「先显示缓存、后台校准」之间的那一帧。 */
let pending: Map<string, () => void> | null = null;

function listDir(path: string): Promise<DirEntry[]> {
  const read = () => (disk[path] ?? []).map((entry) => ({ ...entry }));
  if (!pending) return Promise.resolve(read());
  return new Promise((resolve) => pending?.set(path, () => resolve(read())));
}

const noop = () => undefined;
const BASE_CONTEXT: Omit<FileTreeContextValue, "treeCache"> = {
  openMenu: noop,
  reloadVersions: {},
  subscribeRefresh: () => noop,
  expansionCommand: { mode: "collapse", nonce: 0 },
  selectedPaths: [],
  selectPath: noop,
  dropExpandDir: null,
  remote: false,
};

function Panel({ uuid, root, cache }: { uuid: string; root: string; cache: WorkspaceTreeCache }) {
  const { children, loading, reload } = useRootDirChildren(uuid, root, cache);
  useEffect(() => {
    void reload();
  }, [reload]);
  const value = useMemo(() => ({ ...BASE_CONTEXT, treeCache: cache.view(uuid) }), [cache, uuid]);
  return (
    <FileTreeProvider value={value}>
      {loading && children === null ? <p>loading</p> : null}
      {children ? <FileTreeChildren key={uuid} entries={children} depth={0} /> : null}
    </FileTreeProvider>
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

async function release(): Promise<void> {
  const waiting = pending;
  pending = null;
  await act(async () => {
    for (const resolve of waiting?.values() ?? []) resolve();
    await Promise.resolve();
  });
}

describe("文件树按工作区缓存：来回切换项目", () => {
  let cache: WorkspaceTreeCache;
  beforeEach(() => {
    invokeCmd.mockReset();
    invokeCmd.mockImplementation((_cmd: string, args: { path: string }) => listDir(args.path));
    cache = createWorkspaceTreeCache({ maxWorkspaces: 8, maxNodesPerWorkspace: 1000 });
    pending = null;
    disk = {
      "/a": [d("/a/src"), f("/a/readme.md")],
      "/a/src": [f("/a/src/main.ts"), f("/a/src/old.ts")],
      "/b": [f("/b/only-b.txt")],
    };
  });

  it("切回时先同步显示缓存（含展开的目录），再后台逐层校准差异", async () => {
    const view = render(<Panel uuid="ws-a" root="/a" cache={cache} />);
    await flush();
    fireEvent.click(screen.getByTitle("src"));
    await flush();
    expect(screen.getByTitle("main.ts")).toBeInTheDocument();

    view.rerender(<Panel uuid="ws-b" root="/b" cache={cache} />);
    await flush();
    expect(screen.getByTitle("only-b.txt")).toBeInTheDocument();

    // 外部改动：src 下 old.ts 改名为 renamed.ts，并新增 added.ts。
    disk["/a/src"] = [f("/a/src/main.ts"), f("/a/src/renamed.ts"), f("/a/src/added.ts")];
    pending = new Map();
    const mainBefore = screen.queryByTitle("main.ts");
    expect(mainBefore).toBeNull();
    view.rerender(<Panel uuid="ws-a" root="/a" cache={cache} />);
    // 读盘还没返回：展开的 src 与旧子项已经显示，没有 loading，也没有 B 的条目。
    expect(screen.queryByText("loading")).toBeNull();
    expect(screen.queryByTitle("only-b.txt")).toBeNull();
    const main = screen.getByTitle("main.ts");
    expect(screen.getByTitle("old.ts")).toBeInTheDocument();
    await flush();
    expect(pending?.has("/a")).toBe(true);
    expect(pending?.has("/a/src")).toBe(true);

    await release();
    expect(screen.queryByTitle("old.ts")).toBeNull();
    expect(screen.getByTitle("renamed.ts")).toBeInTheDocument();
    expect(screen.getByTitle("added.ts")).toBeInTheDocument();
    // 没变的条目 DOM 不重挂（按差异合并，不整体替换）。
    expect(screen.getByTitle("main.ts")).toBe(main);
  });

  it("切到没有缓存的项目显示加载态，不残留上一个项目的条目", async () => {
    const view = render(<Panel uuid="ws-a" root="/a" cache={cache} />);
    await flush();
    expect(screen.getByTitle("readme.md")).toBeInTheDocument();

    pending = new Map();
    view.rerender(<Panel uuid="ws-b" root="/b" cache={cache} />);
    expect(screen.queryByTitle("readme.md")).toBeNull();
    expect(screen.queryByTitle("src")).toBeNull();
    expect(screen.getByText("loading")).toBeInTheDocument();
    await flush();
    await release();
    expect(screen.getByTitle("only-b.txt")).toBeInTheDocument();
    expect(screen.queryByText("loading")).toBeNull();
  });

  it("同路径的目录在另一个工作区不继承展开状态", async () => {
    disk = { "/same": [d("/same/src")], "/same/src": [f("/same/src/x.ts")] };
    const view = render(<Panel uuid="ws-a" root="/same" cache={cache} />);
    await flush();
    fireEvent.click(screen.getByTitle("src"));
    await flush();
    expect(screen.getByTitle("x.ts")).toBeInTheDocument();

    view.rerender(<Panel uuid="ws-b" root="/same" cache={cache} />);
    await flush();
    expect(screen.getByTitle("src")).toBeInTheDocument();
    expect(screen.queryByTitle("x.ts")).toBeNull();
  });
});
