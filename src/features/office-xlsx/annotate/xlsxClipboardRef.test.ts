// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { OFFICE_REF_MIME } from "../../../components/Chat/chatInput";
import type { OfficeReference } from "../../../entities/chat";
import { copyXlsxSelection, writeXlsxClipboard } from "./xlsxClipboardRef";

function fakeData() {
  const store = new Map<string, string>();
  return {
    store,
    data: {
      setData: (type: string, value: string) => store.set(type, value),
    } as unknown as DataTransfer,
  };
}

const ref = {
  kind: "xlsx",
  path: "a.xlsx",
  label: "Sheet1 A1:B2",
  text: "1\t2",
} as unknown as OfficeReference;

/** 让 execCommand("copy") 派一个带剪贴板数据的 copy 事件（jsdom 没有真剪贴板）。 */
function stubExecCommand(data: DataTransfer) {
  const exec = vi.fn(() => {
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    document.dispatchEvent(event);
    return true;
  });
  Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
  return exec;
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "execCommand");
});

describe("writeXlsxClipboard", () => {
  it("有引用时写引用 MIME 和纯文本两份", () => {
    const { store, data } = fakeData();
    writeXlsxClipboard(data, "1\t2", ref);
    expect(store.get("text/plain")).toBe("1\t2");
    expect(store.get(OFFICE_REF_MIME)).toContain("Sheet1 A1:B2");
  });

  it("没有引用只写纯文本", () => {
    const { store, data } = fakeData();
    writeXlsxClipboard(data, "x", null);
    expect([...store.keys()]).toEqual(["text/plain"]);
  });
});

describe("copyXlsxSelection", () => {
  it("借 copy 事件写入，后面的复制处理器不再覆盖", () => {
    const { store, data } = fakeData();
    const exec = stubExecCommand(data);
    const later = vi.fn();
    document.addEventListener("copy", later);
    expect(copyXlsxSelection("1\t2", ref)).toBe(true);
    document.removeEventListener("copy", later);
    expect(exec).toHaveBeenCalledWith("copy");
    expect(store.get(OFFICE_REF_MIME)).toBeTruthy();
    expect(later).not.toHaveBeenCalled();
  });

  it("没有 copy 事件可借时退回只写文字", () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    expect(copyXlsxSelection("abc", ref)).toBe(true);
    expect(writeText).toHaveBeenCalledWith("abc");
    Reflect.deleteProperty(navigator, "clipboard");
  });
});
