// @vitest-environment jsdom
/**
 * 跨段右键菜单的复制（copyByCommand）：捕获阶段写好剪贴板后不截断传播，
 * window 上的剪贴板旁路才能记下对话引用，输入框右键「粘贴」时还原成引用 chip。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OFFICE_REF_MIME } from "../../../../components/Chat/chatInput";
import {
  installAppClipboardMirror,
  readClipboardAsPasteEvent,
  resetAppClipboardMirrorForTest,
} from "../../../chat/composer/menuPaste";
import {
  FakeDataTransfer,
  stubCopyCommand,
  type CopyCommandStub,
} from "../../../../test/copyCommandStub";
import {
  buildDocxClipboard,
  copyByCommand,
  DOCX_CLIPBOARD_MIME,
  type DocxClipboardPayload,
} from "../../selection/docxSelectionClipboard";
import { span, THREE } from "../__fixtures__/docxRangeFixtures";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", () => ({ invokeCmd }));

const CONTEXT = { path: "C:/w/a.docx", workspaceRoot: "C:/w", wireIdOf: (key: string) => key };
const RANGE = span(["p0", 6], ["p2", 4]);

let stub: CopyCommandStub;

function payload(referenceOnly: boolean): DocxClipboardPayload {
  const full = buildDocxClipboard(THREE, RANGE, CONTEXT);
  // 与 DocxSelectionMenu 的「复制为对话引用」同口径：不带 HTML。
  return referenceOnly ? { ...full, html: "" } : full;
}

beforeEach(() => {
  stub = stubCopyCommand();
});

afterEach(() => {
  stub.restore();
  resetAppClipboardMirrorForTest();
  vi.unstubAllGlobals();
  invokeCmd.mockReset();
});

describe("copyByCommand", () => {
  it("lets the copy event bubble to window after writing the payload", () => {
    const seen = vi.fn<(event: Event) => void>();
    window.addEventListener("copy", seen);
    try {
      expect(copyByCommand(payload(true))).toBe(true);
    } finally {
      window.removeEventListener("copy", seen);
    }
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0]?.[0].defaultPrevented).toBe(true);
  });

  it("writes only plain text and the reference when copying as a reference", () => {
    copyByCommand(payload(true));
    const data = stub.lastData();
    expect(data?.getData(OFFICE_REF_MIME)).not.toBe("");
    expect(data?.getData(DOCX_CLIPBOARD_MIME.PLAIN)).toBe(payload(true).plain);
    expect(data?.types).not.toContain(DOCX_CLIPBOARD_MIME.HTML);
  });

  it("writes plain text, HTML and the reference for a normal copy", () => {
    copyByCommand(payload(false));
    expect(stub.lastData()?.types).toEqual(
      expect.arrayContaining([
        DOCX_CLIPBOARD_MIME.PLAIN,
        DOCX_CLIPBOARD_MIME.HTML,
        DOCX_CLIPBOARD_MIME.OFFICE_REF,
      ]),
    );
  });

  it("detaches its capture listener afterwards", () => {
    copyByCommand(payload(true));
    document.execCommand("copy");
    expect(stub.lastData()?.types).toEqual([]);
  });
});

describe("right-click paste after copying as a reference", () => {
  it("restores the office reference from the app clipboard mirror", async () => {
    vi.stubGlobal("DataTransfer", FakeDataTransfer);
    invokeCmd.mockResolvedValue([]);
    installAppClipboardMirror();
    const copied = payload(true);
    copyByCommand(copied);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: vi.fn(async () => copied.plain) },
    });
    const event = await readClipboardAsPasteEvent();
    const data = event.clipboardData as unknown as FakeDataTransfer;
    expect(data.getData(OFFICE_REF_MIME)).toBe(copied.reference);
    expect(copied.reference).not.toBeNull();
  });
});
