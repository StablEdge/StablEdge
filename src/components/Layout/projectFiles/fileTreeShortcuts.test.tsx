import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import type { FileMenuHandlers } from "./FileContextMenu";
import { matchShortcut, runTreeShortcut, shortcutLabel } from "./fileTreeShortcuts";
import { changeDirectoryCommand } from "./treeIntegrations";

function key(init: Partial<KeyboardEvent> & { target?: EventTarget }): KeyboardEvent {
  return {
    key: "",
    code: "",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: document.body,
    ...init,
  } as KeyboardEvent;
}

function handlers(): FileMenuHandlers {
  return new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (store, name: string) => (store[name] ??= vi.fn()),
  }) as unknown as FileMenuHandlers;
}

describe("文件树快捷键", () => {
  it("按物理键位匹配，输入框里的按键不拦截", () => {
    expect(matchShortcut(key({ code: "KeyC", ctrlKey: true }))).toBe("copy");
    expect(matchShortcut(key({ code: "KeyC", shiftKey: true, altKey: true, key: "Ç" }))).toBe(
      "copyPath",
    );
    expect(matchShortcut(key({ key: "F2" }))).toBe("rename");
    const input = document.createElement("input");
    expect(matchShortcut(key({ key: "Delete", target: input }))).toBeNull();
  });

  it("Windows：删除只认 Delete，Ctrl / ⌘ 都算主修饰键（行为不变）", () => {
    expect(matchShortcut(key({ key: "Delete" }), false)).toBe("delete");
    expect(matchShortcut(key({ key: "Backspace", metaKey: true }), false)).toBeNull();
    expect(matchShortcut(key({ key: "Backspace", ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key({ code: "KeyC", ctrlKey: true }), false)).toBe("copy");
    expect(matchShortcut(key({ code: "KeyC", metaKey: true }), false)).toBe("copy");
    expect(shortcutLabel("delete", false)).toBe("Delete");
    expect(shortcutLabel("copyRelativePath", false)).toBe("Ctrl+Shift+Alt+C");
  });

  it("macOS：⌘⌫ 删除（Delete 仍可用），主修饰键只认 ⌘，提示用符号", () => {
    expect(matchShortcut(key({ key: "Backspace", metaKey: true }), true)).toBe("delete");
    expect(matchShortcut(key({ key: "Delete" }), true)).toBe("delete");
    expect(matchShortcut(key({ key: "Backspace" }), true)).toBeNull();
    expect(matchShortcut(key({ code: "KeyC", metaKey: true }), true)).toBe("copy");
    expect(matchShortcut(key({ code: "KeyC", ctrlKey: true }), true)).toBeNull();
    expect(shortcutLabel("delete", true)).toBe("⌘⌫");
    expect(shortcutLabel("copyPath", true)).toBe("⌥⇧C");
  });

  it("macOS：输入框 / 重命名编辑态里的 ⌘⌫ 不拦截", () => {
    const input = document.createElement("input");
    expect(matchShortcut(key({ key: "Backspace", metaKey: true, target: input }), true)).toBeNull();
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    Object.defineProperty(editable, "isContentEditable", { value: true });
    expect(
      matchShortcut(key({ key: "Backspace", metaKey: true, target: editable }), true),
    ).toBeNull();
  });

  it("删除作用于全部选中项；没有选中时粘贴到根目录", () => {
    const h = handlers();
    const selected = ["/r/a", "/r/b"];
    const base = { rootPath: "/r", isDir: () => false, handlers: h, canPaste: true };
    expect(runTreeShortcut({ ...base, shortcut: "delete", selectedPaths: selected })).toBe(true);
    expect(h.onDelete).toHaveBeenCalledWith(selected);

    runTreeShortcut({ ...base, shortcut: "paste", selectedPaths: [] });
    expect(h.onPaste).toHaveBeenCalledWith({ kind: "empty", path: "/r" });
  });

  it("剪贴板为空时粘贴不处理，交还默认行为", () => {
    const h = handlers();
    expect(
      runTreeShortcut({
        shortcut: "paste",
        selectedPaths: [],
        rootPath: "/r",
        isDir: () => false,
        handlers: h,
        canPaste: false,
      }),
    ).toBe(false);
  });
});

describe("changeDirectoryCommand", () => {
  it("远端 POSIX shell 用单引号并转义内嵌引号", () => {
    expect(changeDirectoryCommand("/srv/it's", "remote")).toBe("cd '/srv/it'\\''s'");
  });

  it("本机按默认 shell 选写法", () => {
    expect(changeDirectoryCommand("D:\\a b", "cmd")).toBe('cd /d "D:\\a b"');
    expect(changeDirectoryCommand("D:\\it's", "power_shell")).toBe("cd 'D:\\it''s'");
  });
});
