import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useEditableTextContextMenu } from "./EditableTextContextMenu";
import type { PasteEventLike } from "../../features/chat/composer/composerPaste";
import { LARGE_PASTE_LINE_THRESHOLD } from "../../features/chat/composer/constants";
import { registerRecentDrafts } from "../../features/chat/draft/draftLoss";
import {
  RECENT_DRAFTS_ITEM_TEST_ID,
  RECENT_DRAFTS_MENU_TEST_ID,
} from "../../features/chat/draft/RecentDraftsSubmenu";

const readClipboardAsPasteEvent = vi.hoisted(() => vi.fn());
vi.mock("../../features/chat/composer/menuPaste", () => ({
  installAppClipboardMirror: vi.fn(),
  readClipboardAsPasteEvent,
}));

function Harness({
  onMutate = () => undefined,
  onPaste,
}: {
  onMutate?: () => void;
  onPaste?: (event: PasteEventLike) => void;
}) {
  const editableRef = useRef<HTMLDivElement>(null);
  const menu = useEditableTextContextMenu({ editableRef, onMutate, onPaste });
  return (
    <div onContextMenu={(event) => event.preventDefault()}>
      <div
        ref={editableRef}
        contentEditable
        suppressContentEditableWarning
        onContextMenu={menu.onContextMenu}
      >
        hello
      </div>
      {menu.menuElement}
    </div>
  );
}

describe("EditableTextContextMenu", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => true),
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: vi.fn(async () => " pasted") },
    });
  });

  it("在父级屏蔽默认菜单时仍显示全部编辑命令", async () => {
    render(<Harness />);
    const editable = screen.getByText("hello");
    fireEvent.contextMenu(editable, { clientX: 40, clientY: 50 });

    expect(await screen.findByRole("menuitem", { name: /撤销/ })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: /重做/ })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: /剪切/ })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /复制/ })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /粘贴/ })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: /全选/ })).toBeVisible();
  });

  it("粘贴剪贴板文本并通知输入状态同步", async () => {
    const onMutate = vi.fn();
    render(<Harness onMutate={onMutate} />);
    fireEvent.contextMenu(screen.getByText("hello"), { clientX: 40, clientY: 50 });

    fireEvent.click(await screen.findByRole("menuitem", { name: /粘贴/ }));

    await waitFor(() => {
      expect(navigator.clipboard.readText).toHaveBeenCalled();
      expect(document.execCommand).toHaveBeenCalledWith("insertText", false, " pasted");
      expect(onMutate).toHaveBeenCalled();
    });
  });

  it("未传 onPaste 时粘贴超长文本不走 execCommand，整段插入一个文本节点", async () => {
    const big = Array.from({ length: LARGE_PASTE_LINE_THRESHOLD + 5 }, (_, i) => `l${i}`).join(
      "\n",
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: vi.fn(async () => big) },
    });
    const onMutate = vi.fn();
    render(<Harness onMutate={onMutate} />);
    const editable = screen.getByText("hello");
    fireEvent.contextMenu(editable, { clientX: 40, clientY: 50 });

    fireEvent.click(await screen.findByRole("menuitem", { name: /粘贴/ }));

    await waitFor(() => expect(onMutate).toHaveBeenCalled());
    expect(document.execCommand).not.toHaveBeenCalledWith("insertText", false, big);
    expect(editable.textContent).toContain(big);
  });

  it("传了 onPaste 时把完整剪贴板交给它，与 Ctrl+V 同一处理", async () => {
    const event = { clipboardData: null, preventDefault: () => undefined };
    readClipboardAsPasteEvent.mockResolvedValue(event);
    const onPaste = vi.fn();
    render(<Harness onPaste={onPaste} />);
    fireEvent.contextMenu(screen.getByText("hello"), { clientX: 40, clientY: 50 });

    fireEvent.click(await screen.findByRole("menuitem", { name: /粘贴/ }));

    await waitFor(() => expect(onPaste).toHaveBeenCalledWith(event));
    expect(document.execCommand).not.toHaveBeenCalledWith("insertText", false, " pasted");
  });

  it("保留选区并执行剪切", async () => {
    render(<Harness />);
    const editable = screen.getByText("hello");
    const range = document.createRange();
    range.selectNodeContents(editable);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    fireEvent.contextMenu(editable, { clientX: 40, clientY: 50 });
    const cut = await screen.findByRole("menuitem", { name: /剪切/ });
    expect(cut).toBeEnabled();
    fireEvent.click(cut);

    expect(document.execCommand).toHaveBeenCalledWith("cut");
  });

  it("只有登记过最近草稿的编辑区有「恢复最近草稿」，二级点一版即恢复（Q-286-11）", async () => {
    render(<Harness />);
    const editable = screen.getByText("hello");
    fireEvent.contextMenu(editable, { clientX: 40, clientY: 50 });
    await screen.findByRole("menuitem", { name: /全选/ });
    expect(screen.queryByTestId(RECENT_DRAFTS_MENU_TEST_ID)).toBeNull();

    const restore = vi.fn();
    const version = { text: "被替换的原文", savedAt: Date.now() };
    const unregister = registerRecentDrafts(editable, () => ({ versions: [version], restore }));
    fireEvent.contextMenu(editable, { clientX: 40, clientY: 50 });
    const trigger = await screen.findByTestId(RECENT_DRAFTS_MENU_TEST_ID);
    expect(trigger).toBeEnabled();
    fireEvent.mouseEnter(trigger);
    const items = await screen.findAllByTestId(RECENT_DRAFTS_ITEM_TEST_ID);
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain(version.text);
    fireEvent.click(items[0]);

    await waitFor(() => expect(restore).toHaveBeenCalledWith(version));
    unregister();
  });
});
