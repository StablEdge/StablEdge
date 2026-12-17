// @vitest-environment jsdom
/**
 * 代码引用复制按钮（copyWithReference）：捕获阶段写好剪贴板后不截断传播，
 * window 上的剪贴板旁路才能记下引用，输入框右键「粘贴」时还原成引用块。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildCodeReference,
  CODE_REF_MIME,
} from "../../../components/Chat/chatInput/codeReference";
import { stubCopyCommand, type CopyCommandStub } from "../../../test/copyCommandStub";
import { copyWithReference } from "./sourceReference";

const TEXT = "line 3\nline 4";
const REF = buildCodeReference({
  absPath: "D:/doc.md",
  startLine: 3,
  endLine: 4,
  text: TEXT,
  languageId: "markdown",
  workspaceRoot: null,
});

let stub: CopyCommandStub;

beforeEach(() => {
  stub = stubCopyCommand();
});

afterEach(() => {
  stub.restore();
});

describe("copyWithReference", () => {
  it("lets the copy event bubble to window with both formats written", () => {
    const seen = vi.fn<(event: Event) => void>();
    window.addEventListener("copy", seen);
    try {
      copyWithReference(TEXT, REF);
    } finally {
      window.removeEventListener("copy", seen);
    }
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0]?.[0].defaultPrevented).toBe(true);
    expect(stub.lastData()?.getData("text/plain")).toBe(TEXT);
    expect(stub.lastData()?.getData(CODE_REF_MIME)).not.toBe("");
  });
});
