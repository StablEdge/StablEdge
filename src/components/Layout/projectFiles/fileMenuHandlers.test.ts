import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { FileMenuHandlers as MenuHandlers } from "./FileContextMenu";
import type { FileMenuHandlers } from "./fileMenuHandlers";
import { runTreeShortcut } from "./fileTreeShortcuts";

function handlers(): FileMenuHandlers {
  return new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (store, name: string) => (store[name] ??= vi.fn()),
  }) as unknown as FileMenuHandlers;
}

type ShortcutHandlers = Parameters<typeof runTreeShortcut>[0]["handlers"];
const isDir = (path: string) => path === "/r/d";

/** 回调集合下沉到 fileMenuHandlers，断开 FileContextMenu ↔ fileTreeShortcuts 的循环。 */
describe("FileMenuHandlers 下沉为叶子模块", () => {
  it("FileContextMenu 仍按原名导出同一个类型，快捷键收的也是它", () => {
    expectTypeOf<MenuHandlers>().toEqualTypeOf<FileMenuHandlers>();
    expectTypeOf<ShortcutHandlers>().toEqualTypeOf<FileMenuHandlers>();
  });

  it("快捷键照旧按选中项调用对应回调", () => {
    const h = handlers();
    const base = { rootPath: "/r", isDir, handlers: h, canPaste: true };
    expect(runTreeShortcut({ ...base, shortcut: "rename", selectedPaths: ["/r/a"] })).toBe(true);
    expect(h.onRename).toHaveBeenCalledWith("/r/a");
    expect(runTreeShortcut({ ...base, shortcut: "paste", selectedPaths: ["/r/d"] })).toBe(true);
    expect(h.onPaste).toHaveBeenCalledWith({ kind: "dir", path: "/r/d" });
    expect(runTreeShortcut({ ...base, shortcut: "findInFolder", selectedPaths: ["/r/a"] })).toBe(
      true,
    );
    expect(h.onFindInFolder).toHaveBeenCalledWith("/r");
    expect(runTreeShortcut({ ...base, shortcut: "copy", selectedPaths: [] })).toBe(false);
    expect(h.onCopy).not.toHaveBeenCalled();
  });
});
