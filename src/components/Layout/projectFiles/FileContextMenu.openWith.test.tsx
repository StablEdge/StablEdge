import { fireEvent, render, screen, within } from "@testing-library/react";
import { Puzzle } from "../../../shared/ui/icons";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileContextMenu, type FileMenuHandlers } from "./FileContextMenu";
import type { MenuTarget } from "./useFileContextMenu";

const mocks = vi.hoisted(() => ({
  openPlugin: vi.fn(),
  openBuiltin: vi.fn(),
  pluginPaths: [] as string[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../features/git-actions/treeCommitAssist", () => ({
  agentCommitFromTree: vi.fn(),
  useHasChangesUnder: () => false,
}));
vi.mock("../../../features/chat/composerInsert", () => ({
  useComposerInsertRegistry: (select: (s: { ids: Record<string, true> }) => unknown) =>
    select({ ids: {} }),
}));
vi.mock("../../Chat/chatCards/openWithApps", () => ({
  loadExternalEditors: () => Promise.resolve([]),
  editorsForPath: () => [],
}));
// 与对话 / 产物「打开方式」菜单同一个插件组 hook：这里给出两个候选。
vi.mock("../../../features/plugin-editors/usePluginEditorMenuEntries", () => ({
  usePluginEditorMenuEntries: (path: string) => {
    mocks.pluginPaths.push(path);
    if (!path.endsWith(".drawio")) return [];
    return ["drawio", "diagrams"].map((editorId) => ({
      id: `plugin:com.example/${editorId}`,
      label: `open ${editorId}`,
      icon: Puzzle,
      run: () => mocks.openPlugin(path, editorId),
    }));
  },
}));
vi.mock("../../../features/plugin-editors/openPluginEditor", () => ({
  openInBuiltinEditor: mocks.openBuiltin,
}));

function renderMenu(target: MenuTarget, options: { remote?: boolean; selected?: string[] } = {}) {
  const handlers = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (store, name: string) => (store[name] ??= vi.fn()),
  }) as unknown as FileMenuHandlers;
  render(
    <FileContextMenu
      menu={{ x: 10, y: 10, target }}
      canPaste={false}
      remote={options.remote}
      selectedPaths={options.selected}
      menuRef={{ current: null }}
      closeMenu={vi.fn()}
      handlers={handlers}
    />,
  );
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-menu-item"));
}

beforeEach(() => {
  mocks.openPlugin.mockReset();
  mocks.openBuiltin.mockReset();
  mocks.pluginPaths = [];
});

describe("FileContextMenu · 打开方式里的插件编辑器", () => {
  it("列出全部插件候选，并给出切回内置编辑器的项", () => {
    const items = renderMenu({ kind: "file", path: "D:\\p\\a.drawio" });
    expect(items).toEqual(
      expect.arrayContaining([
        "plugin:com.example/drawio",
        "plugin:com.example/diagrams",
        "openBuiltin",
      ]),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /open diagrams/ }));
    expect(mocks.openPlugin).toHaveBeenCalledWith("D:\\p\\a.drawio", "diagrams");
    fireEvent.click(screen.getByRole("menuitem", { name: /pluginEditor\.menu\.openBuiltin/ }));
    expect(mocks.openBuiltin).toHaveBeenCalledWith("D:\\p\\a.drawio");
  });

  it("没有插件候选时不出现插件组与内置项", () => {
    const items = renderMenu({ kind: "file", path: "D:\\p\\a.ts" });
    expect(items.some((id) => id?.startsWith("plugin:"))).toBe(false);
    expect(items).not.toContain("openBuiltin");
  });

  it("远程文件与多选不查插件候选", () => {
    expect(
      renderMenu({ kind: "file", path: "/srv/a.drawio" }, { remote: true }).some((id) =>
        id?.startsWith("plugin:"),
      ),
    ).toBe(false);
    expect(mocks.pluginPaths.every((path) => path === "")).toBe(true);
  });
});
