import type { ClipboardEvent } from "react";

import {
  buildOfficeReference,
  OFFICE_REF_MIME,
  serializeOfficeRef,
} from "../../../components/Chat/chatInput";
import { HEADER_FOOTER_LAYER_SELECTOR } from "./docxHeaderFooterLayer";
import { withEngineLineBreaksHidden } from "./docxLineText";

/** key → 磁盘字节里的线上 id（p<n> / tbl<n>）；本地新建、未保存的块返回 null。 */
export type DocxWireIdOf = (key: string) => string | null;

const sameId: DocxWireIdOf = (key) => key;

/**
 * 引用给智能体的起止块 id：页面上的是稳定 key，智能体拿它调 docx 工具要的是线上 id。
 * 两端落在本地新段上时向里收到最近的磁盘里有的段；一个都没有返回 null（只复制纯文字）。
 */
export function wireBlockRange(
  keys: readonly string[],
  wireIdOf: DocxWireIdOf,
): { startBlockId: string; endBlockId: string } | null {
  const wire = keys.map(wireIdOf).filter((id): id is string => id !== null);
  if (wire.length === 0) return null;
  return { startBlockId: wire[0]!, endBlockId: wire[wire.length - 1]! };
}

/** 复制：选区里的正文段落写成 office 引用（块序号 / 线上 id），纯文字照旧。 */
export function copyAsOfficeRef(
  event: ClipboardEvent<HTMLDivElement>,
  path: string,
  workspaceRoot: string | null,
  wireIdOf: DocxWireIdOf = sameId,
): void {
  // 右键菜单的复制已在捕获阶段写好剪贴板，这里不覆盖。
  if (event.isDefaultPrevented()) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const root = event.currentTarget;
  // 自算断行的换行不是文字：取 innerText / 选区文字时临时隐藏。
  const { blocks: picked, plain } = withEngineLineBreaksHidden(root, () => ({
    blocks: Array.from(root.querySelectorAll<HTMLElement>("[data-docx-block-index]"))
      // 页眉页脚不是正文块：跨页选区会扫过它们，不进引用。
      .filter((node) => !node.closest(HEADER_FOOTER_LAYER_SELECTOR))
      .filter((node) => range.intersectsNode(node))
      .map((node) => ({
        id: node.dataset.docxBlockId ?? "",
        index: Number(node.dataset.docxBlockIndex ?? "0"),
        text: node.innerText.trim(),
      })),
    plain: selection.toString(),
  }));
  const paragraphs = picked
    .filter((item) => item.id && item.index > 0)
    // 跨页拆分的段落会渲染两份完整文本，按 id 去重避免引用内容重复。
    .filter((item, idx, list) => list.findIndex((x) => x.id === item.id) === idx);
  if (paragraphs.length === 0) return;
  paragraphs.sort((a, b) => a.index - b.index);
  const first = paragraphs[0]!;
  const last = paragraphs[paragraphs.length - 1]!;
  const ids = wireBlockRange(
    paragraphs.map((item) => item.id),
    wireIdOf,
  );
  if (!ids) return;
  const ref = buildOfficeReference({
    absPath: path,
    kind: "docx",
    workspaceRoot,
    text: paragraphs.map((item) => item.text).join("\n"),
    locator: {
      kind: "docx",
      startBlock: first.index,
      endBlock: last.index,
      ...ids,
    },
  });
  event.clipboardData.setData(OFFICE_REF_MIME, serializeOfficeRef(ref));
  event.clipboardData.setData("text/plain", plain);
  event.preventDefault();
}
