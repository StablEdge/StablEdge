import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FileContextMenu, type FileMenuHandlers } from "./FileContextMenu";
import type { MenuTarget } from "./useFileContextMenu";

const mocks = vi.hoisted(() => ({
  changedByPath: {} as Record<string, string>,
  composerIds: {} as Record<string, true>,
  agentCommitFromTree: vi.fn(),
  linuxHost: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../features/git-actions/treeCommitAssist", () => ({
  agentCommitFromTree: mocks.agentCommitFromTree,
  useHasChangesUnder: (paths: string[]) =>
    Object.keys(mocks.changedByPath).some((key) => paths.some((p) => key.startsWith(p))),
}));
// 宿主平台显式固定：默认按非 Linux 查菜单，Linux 上少的项单独一条用例。
vi.mock("../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/hostPlatform")>()),
  isLinuxHost: () => mocks.linuxHost,
}));
vi.mock("../../../features/chat/composerInsert", () => ({
  useComposerInsertRegistry: (select: (s: { ids: Record<string, true> }) => unknown) =>
    select({ ids: mocks.composerIds }),
}));

function makeHandlers(): FileMenuHandlers {
  return new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (store, name: string) => (store[name] ??= vi.fn()),
  }) as unknown as FileMenuHandlers;
}

function renderMenu(
  target: MenuTarget,
  options: { remote?: boolean; selectedPaths?: string[]; canPaste?: boolean } = {},
) {
  const handlers = makeHandlers();
  const closeMenu = vi.fn();
  render(
    <FileContextMenu
      menu={{ x: 10, y: 10, target }}
      canPaste={options.canPaste ?? false}
      remote={options.remote}
      selectedPaths={options.selectedPaths}
      menuRef={{ current: null }}
      closeMenu={closeMenu}
      handlers={handlers}
    />,
  );
  const items = within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-menu-item"));
  return { handlers, closeMenu, items };
}

describe("FileContextMenu · VS Code 式分组", () => {
  it("远程文件夹：与 VS Code 同序，提供下载，不出现本机专用项", () => {
    const { items } = renderMenu({ kind: "dir", path: "/srv/app/src" }, { remote: true });
    expect(items).toEqual([
      "newFile",
      "newFolder",
      "openInTerminal",
      "addToChat",
      "addToNewChat",
      "findInFolder",
      "cut",
      "copy",
      "paste",
      "download",
      "copyPath",
      "copyRelativePath",
      "rename",
      "delete",
      "expandAll",
      "collapseAll",
    ]);
  });

  it("本机文件：保留系统程序打开 / 资源管理器 / 系统剪贴板，没有下载", () => {
    const { items } = renderMenu({ kind: "file", path: "D:\\p\\a.ts" });
    expect(items).toContain("open");
    expect(items).toContain("reveal");
    expect(items).toContain("copyToSystemClipboard");
    expect(items).not.toContain("download");
    expect(items).not.toContain("newFile");
  });

  it("Linux 本机文件：系统文件剪贴板还没做，不显示这一项，其它项不变", () => {
    const elsewhere = renderMenu({ kind: "file", path: "/home/u/p/a.ts" }).items;
    cleanup();
    mocks.linuxHost = true;
    try {
      const { items } = renderMenu({ kind: "file", path: "/home/u/p/a.ts" });
      expect(items).not.toContain("copyToSystemClipboard");
      expect(items).toEqual(elsewhere.filter((id) => id !== "copyToSystemClipboard"));
    } finally {
      mocks.linuxHost = false;
    }
  });

  it("快捷键显示在右侧，没有可粘贴内容时粘贴置灰", () => {
    renderMenu({ kind: "file", path: "/srv/app/a.ts" }, { remote: true });
    const rename = screen.getByRole("menuitem", { name: /files\.menu\.rename/ });
    expect(rename).toHaveTextContent("F2");
    expect(screen.getByRole("menuitem", { name: /files\.menu\.copyPath/ })).toHaveTextContent(
      "Shift+Alt+C",
    );
    expect(screen.getByRole("menuitem", { name: /files\.menu\.paste/ })).toBeDisabled();
  });

  it("右键的项在多选里时，剪切 / 删除 / 下载作用于整组", () => {
    const selected = ["/srv/app/a.ts", "/srv/app/b.ts"];
    const { handlers, closeMenu, items } = renderMenu(
      { kind: "file", path: "/srv/app/b.ts" },
      { remote: true, selectedPaths: selected },
    );
    expect(items).not.toContain("rename");
    fireEvent.click(screen.getByRole("menuitem", { name: /files\.menu\.download/ }));
    expect(handlers.onDownload).toHaveBeenCalledWith(selected);
    expect(closeMenu).toHaveBeenCalled();
  });

  it("有 Git 改动的项提供「让 Agent 提交」两个去向；没有输入框时复制项置灰", () => {
    mocks.changedByPath = {};
    expect(renderMenu({ kind: "dir", path: "D:\\p\\docs" }).items).not.toContain(
      "agentCommitToNew",
    );
    cleanup();

    mocks.changedByPath = { "D:\\p\\src/a.ts": "modified" };
    mocks.composerIds = {};
    const { items } = renderMenu({ kind: "dir", path: "D:\\p\\src" });
    expect(items).toEqual(expect.arrayContaining(["agentCommitToComposer", "agentCommitToNew"]));
    expect(
      screen.getByRole("menuitem", { name: /files\.menu\.agentCommitToComposer/ }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: /files\.menu\.agentCommitToNew/ }));
    expect(mocks.agentCommitFromTree).toHaveBeenCalledWith(["D:\\p\\src"], "new");
    mocks.changedByPath = {};
  });

  it("文件上的「在集成终端中打开」进入其所在目录", () => {
    const { handlers } = renderMenu({ kind: "file", path: "/srv/app/src/a.ts" }, { remote: true });
    fireEvent.click(screen.getByRole("menuitem", { name: /files\.menu\.openInTerminal/ }));
    expect(handlers.onOpenInTerminal).toHaveBeenCalledWith("/srv/app/src");
  });
});
