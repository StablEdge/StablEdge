import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { GlobalEditContextMenu, GLOBAL_EDIT_MENU_TEST_ID } from "./GlobalEditContextMenu";
import { editMenuAvailability, resolveEditTarget } from "./editTarget";

const execCommand = vi.fn(() => true);
const readText = vi.fn(async () => "pasted");

function rightClick(element: Element): MouseEvent {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10 });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

function menu(): HTMLElement | null {
  return screen.queryByTestId(GLOBAL_EDIT_MENU_TEST_ID);
}

function Harness() {
  return (
    <>
      <input data-testid="field" defaultValue="hello world" />
      <textarea data-testid="area" defaultValue="note" />
      <input data-testid="number" type="number" defaultValue="42" />
      <div data-testid="plain">plain text</div>
      <div
        data-testid="custom"
        onContextMenu={(event) => {
          event.preventDefault();
        }}
      >
        <input data-testid="custom-field" defaultValue="inner" />
      </div>
      <div
        data-testid="stopper"
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <textarea data-testid="stopper-area" defaultValue="x" />
      </div>
      <GlobalEditContextMenu />
    </>
  );
}

describe("GlobalEditContextMenu", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    execCommand.mockClear();
    readText.mockClear();
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    window.getSelection()?.removeAllRanges();
  });

  it("input 右键弹通用编辑菜单，并挡掉原生菜单", () => {
    render(<Harness />);
    const field = screen.getByTestId("field") as HTMLInputElement;
    field.setSelectionRange(0, 0);
    const event = rightClick(field);
    expect(event.defaultPrevented).toBe(true);
    expect(menu()).not.toBeNull();
    expect(screen.getByRole("menuitem", { name: /剪切/ })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /复制/ })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /粘贴/ })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: /全选/ })).toBeEnabled();
  });

  it("textarea 有选区时剪切执行 cut 并还原选区", () => {
    render(<Harness />);
    const area = screen.getByTestId("area") as HTMLTextAreaElement;
    area.setSelectionRange(0, 2);
    rightClick(area);
    fireEvent.click(screen.getByRole("menuitem", { name: /剪切/ }));
    expect(execCommand).toHaveBeenCalledWith("cut");
    expect(area.selectionStart).toBe(0);
    expect(area.selectionEnd).toBe(2);
    expect(menu()).toBeNull();
  });

  it("粘贴读剪贴板后经 insertText 插入", async () => {
    render(<Harness />);
    rightClick(screen.getByTestId("field"));
    fireEvent.click(screen.getByRole("menuitem", { name: /粘贴/ }));
    await waitFor(() => expect(execCommand).toHaveBeenCalledWith("insertText", false, "pasted"));
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it("数字框不支持选区 API：只给粘贴与全选，粘贴时不调 setSelectionRange", async () => {
    render(<Harness />);
    const field = screen.getByTestId("number") as HTMLInputElement;
    const setRange = vi.spyOn(field, "setSelectionRange");
    rightClick(field);
    expect(screen.getByRole("menuitem", { name: /剪切/ })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /复制/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("menuitem", { name: /粘贴/ }));
    await waitFor(() => expect(execCommand).toHaveBeenCalledWith("insertText", false, "pasted"));
    expect(setRange).not.toHaveBeenCalled();
  });

  it("已有自绘菜单的区域不重复弹", () => {
    render(<Harness />);
    const event = rightClick(screen.getByTestId("custom-field"));
    expect(event.defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
  });

  it("自绘菜单 stopPropagation 时也不弹，且原生菜单仍被挡掉", () => {
    render(<Harness />);
    const event = rightClick(screen.getByTestId("stopper-area"));
    expect(event.defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
  });

  it("普通区域无选区时只挡原生菜单，不弹编辑菜单", () => {
    render(<Harness />);
    const event = rightClick(screen.getByTestId("plain"));
    expect(event.defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
  });

  it("普通区域有选中文字时只给复制", () => {
    render(<Harness />);
    const plain = screen.getByTestId("plain");
    const range = document.createRange();
    range.selectNodeContents(plain);
    window.getSelection()?.addRange(range);
    rightClick(plain);
    expect(screen.getByRole("menuitem", { name: /复制/ })).toBeEnabled();
    expect(screen.queryByRole("menuitem", { name: /粘贴/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /复制/ }));
    expect(execCommand).toHaveBeenCalledWith("copy");
  });
});

describe("editMenuAvailability", () => {
  it("密码框不允许剪切 / 复制，只读框不允许剪切 / 粘贴", () => {
    const secret = document.createElement("input");
    secret.type = "password";
    secret.value = "abc";
    document.body.append(secret);
    secret.setSelectionRange(0, 3);
    const secretTarget = resolveEditTarget(secret);
    expect(secretTarget && editMenuAvailability(secretTarget, true)).toMatchObject({
      cut: false,
      copy: false,
      paste: true,
    });

    const locked = document.createElement("textarea");
    locked.readOnly = true;
    locked.value = "abc";
    document.body.append(locked);
    locked.setSelectionRange(0, 3);
    const lockedTarget = resolveEditTarget(locked);
    expect(lockedTarget && editMenuAvailability(lockedTarget, true)).toMatchObject({
      cut: false,
      copy: true,
      paste: false,
    });
    secret.remove();
    locked.remove();
  });

  it("Monaco / xterm 的隐藏 textarea 不弹通用菜单", () => {
    const host = document.createElement("div");
    host.className = "monaco-editor";
    const hidden = document.createElement("textarea");
    host.append(hidden);
    document.body.append(host);
    expect(resolveEditTarget(hidden)).toBeNull();
    host.remove();
  });

  it("xterm 与 data-native-edit-menu=off 区域同样跳过", () => {
    for (const mark of ["xterm", "off"]) {
      const host = document.createElement("div");
      if (mark === "xterm") host.className = "xterm";
      else host.setAttribute("data-native-edit-menu", "off");
      const hidden = document.createElement("textarea");
      host.append(hidden);
      document.body.append(host);
      expect(resolveEditTarget(hidden)).toBeNull();
      host.remove();
    }
  });

  it("勾选框不算文本输入", () => {
    const box = document.createElement("input");
    box.type = "checkbox";
    document.body.append(box);
    expect(resolveEditTarget(box)).toBeNull();
    box.remove();
  });
});
