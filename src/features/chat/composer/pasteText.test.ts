// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NUL_CHAR } from "../../../shared/format/nulChar";
import { LONG_TEXT_THRESHOLD } from "../../../stores/chatActions/longTextOffload";
import { LARGE_PASTE_LINE_THRESHOLD } from "./constants";
import { insertPastedText, isLargePasteText } from "./pasteText";

const manyLines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

describe("isLargePasteText", () => {
  it("按字符数或行数任一超过阈值判定", () => {
    expect(isLargePasteText("x".repeat(LONG_TEXT_THRESHOLD))).toBe(false);
    expect(isLargePasteText("x".repeat(LONG_TEXT_THRESHOLD + 1))).toBe(true);
    expect(isLargePasteText(manyLines(LARGE_PASTE_LINE_THRESHOLD))).toBe(false);
    expect(isLargePasteText(manyLines(LARGE_PASTE_LINE_THRESHOLD + 1))).toBe(true);
  });

  it("按 Unicode 字符计数，emoji 不算两个字", () => {
    expect(isLargePasteText("😀".repeat(LONG_TEXT_THRESHOLD))).toBe(false);
  });
});

describe("insertPastedText", () => {
  let host: HTMLDivElement;
  const execCommand = vi.fn(() => true);

  beforeEach(() => {
    host = document.createElement("div");
    host.contentEditable = "true";
    document.body.append(host);
    execCommand.mockClear();
    document.execCommand = execCommand;
  });
  afterEach(() => host.remove());

  it("阈值以下照旧走原生 insertText", () => {
    expect(insertPastedText(host, "short", vi.fn())).toBe("native");
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "short");
  });

  it("超过阈值不调用 execCommand，交给 onLarge", () => {
    const onLarge = vi.fn();
    const text = manyLines(LARGE_PASTE_LINE_THRESHOLD + 10);
    expect(insertPastedText(host, text, onLarge)).toBe("large");
    expect(execCommand).not.toHaveBeenCalled();
    expect(onLarge).toHaveBeenCalledWith(text);
  });

  it("没有 onLarge 时一次性插入单个文本节点", () => {
    const text = manyLines(LARGE_PASTE_LINE_THRESHOLD + 10);
    insertPastedText(host, text);
    expect(execCommand).not.toHaveBeenCalled();
    expect(host.childNodes).toHaveLength(1);
    expect(host.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(host.textContent).toBe(text);
  });

  it("空文本什么都不做", () => {
    expect(insertPastedText(host, "")).toBe("none");
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("插入前剥掉 NUL，纯 NUL 当作空文本", () => {
    expect(insertPastedText(host, `${NUL_CHAR}a${NUL_CHAR}b${NUL_CHAR}`)).toBe("native");
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "ab");
    execCommand.mockClear();
    expect(insertPastedText(host, NUL_CHAR.repeat(3))).toBe("none");
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("超长文本交给 onLarge 前同样剥掉 NUL", () => {
    const onLarge = vi.fn();
    const text = manyLines(LARGE_PASTE_LINE_THRESHOLD + 10);
    insertPastedText(host, `${NUL_CHAR}${text}`, onLarge);
    expect(onLarge).toHaveBeenCalledWith(text);
  });
});
