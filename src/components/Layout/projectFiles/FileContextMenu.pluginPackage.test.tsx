import { render, screen, within } from "@testing-library/react";
import { Puzzle } from "../../../shared/ui/icons";
import { describe, expect, it, vi } from "vitest";
import { FileContextMenu, type FileMenuHandlers } from "./FileContextMenu";
import type { MenuTarget } from "./useFileContextMenu";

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
// 假设有插件声明能打开任意文件：插件项照常列出，但插件包不给「用内置编辑器打开」。
vi.mock("../../../features/plugin-editors/usePluginEditorMenuEntries", () => ({
  usePluginEditorMenuEntries: (path: string) =>
    path ? [{ id: "plugin:com.example/any", label: "open any", icon: Puzzle, run: vi.fn() }] : [],
}));
vi.mock("../../../features/plugin-editors/openPluginEditor", () => ({
  openInBuiltinEditor: vi.fn(),
}));

function menuItems(target: MenuTarget): Array<string | null> {
  const handlers = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (store, name: string) => (store[name] ??= vi.fn()),
  }) as unknown as FileMenuHandlers;
  render(
    <FileContextMenu
      menu={{ x: 10, y: 10, target }}
      canPaste={false}
      menuRef={{ current: null }}
      closeMenu={vi.fn()}
      handlers={handlers}
    />,
  );
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-menu-item"));
}

describe("FileContextMenu · plugin packages", () => {
  it("hides the built-in editor entry for .seplugin in any letter case", () => {
    const items = menuItems({ kind: "file", path: "D:\\p\\writer.SEPLUGIN" });
    expect(items).toContain("plugin:com.example/any");
    expect(items).not.toContain("openBuiltin");
  });

  it("keeps the built-in editor entry for other files", () => {
    expect(menuItems({ kind: "file", path: "D:\\p\\a.drawio" })).toContain("openBuiltin");
  });
});
