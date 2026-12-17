/** 复制成 office 引用：页面上的块 id 是稳定 key，引用里给智能体的必须是线上 id（p<n>）。 */
import type { ClipboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OFFICE_REF_MIME } from "../../../../components/Chat/chatInput";
import { assignDocxKeys, toWireId } from "../../model/docxIdentity";
import type { DocxModel } from "../../model/docxModel";
import { copyAsOfficeRef, wireBlockRange } from "../../ui/docxCopyOfficeRef";

type Block = DocxModel["blocks"][number];

function paragraph(id: string, text: string, paraId?: string): Block {
  return {
    kind: "paragraph",
    id,
    text,
    runs: [],
    numberingText: null,
    style: { align: "left" },
    ...(paraId ? { paraId } : {}),
  };
}

function model(blocks: Block[]): DocxModel {
  return {
    page: {
      widthTwips: 12240,
      heightTwips: 15840,
      margin: { topTwips: 1440, rightTwips: 1440, bottomTwips: 1440, leftTwips: 1440 },
      backgroundColor: null,
      defaultFontFamily: null,
      defaultSizeHalfPt: null,
      defaultLineTwips: null,
      defaultLineRule: null,
      docGridLinePitchTwips: null,
    },
    blocks,
    images: [],
    twipsPerInch: 1440,
    sections: [],
  };
}

/**
 * 按 key 渲染块节点（与纸面一样带 data-docx-block-index / id），全选后触发复制。
 * `prevented`：事件已被别的复制（右键菜单）在捕获阶段写好。
 */
function copyBlocks(keys: string[], wireIdOf?: (key: string) => string | null, prevented = false) {
  const root = document.createElement("div");
  keys.forEach((key, index) => {
    const node = document.createElement("div");
    node.dataset.docxBlockIndex = String(index + 1);
    node.dataset.docxBlockId = key;
    node.textContent = `text ${key}`;
    Object.defineProperty(node, "innerText", { value: `text ${key}`, configurable: true });
    root.appendChild(node);
  });
  document.body.appendChild(root);
  const range = document.createRange();
  range.selectNodeContents(root);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const setData = vi.fn();
  const event = {
    currentTarget: root,
    clipboardData: { setData },
    preventDefault: vi.fn(),
    isDefaultPrevented: () => prevented,
  } as unknown as ClipboardEvent<HTMLDivElement>;
  copyAsOfficeRef(event, "C:/w/a.docx", "C:/w", wireIdOf);
  if (prevented) expect(setData).not.toHaveBeenCalled();
  const raw = setData.mock.calls.find(([mime]) => mime === OFFICE_REF_MIME)?.[1] as
    | string
    | undefined;
  return raw ? (JSON.parse(raw) as { locator: Record<string, unknown> }) : null;
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("copyAsOfficeRef", () => {
  it("writes positional ids for paraId-keyed paragraphs", () => {
    const keyed = assignDocxKeys(
      model([
        paragraph("p0", "a"),
        paragraph("p1", "b", "0000ABCD"),
        paragraph("p2", "c", "0000ABCE"),
      ]),
      null,
    );
    const ref = copyBlocks(["w0000ABCD", "w0000ABCE"], (key) => toWireId(keyed, key));
    expect(ref?.locator).toMatchObject({ kind: "docx", startBlockId: "p1", endBlockId: "p2" });
  });

  it("skips local unsaved paragraphs at the ends", () => {
    const keyed = assignDocxKeys(model([paragraph("p0", "a", "00000001")]), null);
    const ref = copyBlocks(["n0", "w00000001", "n1"], (key) => toWireId(keyed, key));
    expect(ref?.locator).toMatchObject({ startBlockId: "p0", endBlockId: "p0" });
  });

  it("falls back to plain text when nothing selected exists on disk yet", () => {
    const keyed = assignDocxKeys(model([paragraph("p0", "a")]), null);
    expect(copyBlocks(["n0"], (key) => toWireId(keyed, key))).toBeNull();
  });

  it("without a translator the key is taken as the positional id", () => {
    expect(copyBlocks(["p3"])?.locator).toMatchObject({ startBlockId: "p3", endBlockId: "p3" });
  });

  it("does not overwrite a clipboard the menu copy already wrote", () => {
    expect(copyBlocks(["p3"], undefined, true)).toBeNull();
  });
});

describe("wireBlockRange", () => {
  it("takes the first and last translatable ids", () => {
    const wire: Record<string, string> = { a: "p0", c: "p2" };
    expect(wireBlockRange(["x", "a", "b", "c", "y"], (key) => wire[key] ?? null)).toEqual({
      startBlockId: "p0",
      endBlockId: "p2",
    });
    expect(wireBlockRange(["x"], () => null)).toBeNull();
  });
});
