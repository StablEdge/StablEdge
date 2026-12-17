/**
 * 撤销栈端到端用例的文档夹具：两处修订（Alice 的插入、Bob 的删除）、一串批注（id 5 + 回复 6）、一段纯文字。
 * 段落：p0 含插入、p1 含删除、p2 含批注锚点、p3 纯文字。
 */
import type { DocxRevision } from "../../../../../generated/commands";
import type { DocxModel } from "../../../model/docxModel";
import { createHarness, type DocxWorker } from "./docxHistoryHarness";

const DATE = "2026-02-01T10:00:00Z";
const rev = (id: number, author: string) => `w:id="${id}" w:author="${author}" w:date="${DATE}"`;
const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;

const BODY = [
  p(`${t("Hello ")}<w:ins ${rev(1, "Alice")}>${t("brave ")}</w:ins>${t("world")}`),
  p(
    `${t("Keep ")}<w:del ${rev(2, "Bob")}><w:r><w:delText xml:space="preserve">this </w:delText></w:r></w:del>${t("text")}`,
  ),
  p(
    `<w:commentRangeStart w:id="5"/><w:commentRangeStart w:id="6"/>${t("Noted")}<w:commentRangeEnd w:id="5"/><w:commentRangeEnd w:id="6"/><w:r><w:commentReference w:id="5"/></w:r><w:r><w:commentReference w:id="6"/></w:r>${t(" here")}`,
  ),
  p(t("Plain paragraph")),
].join("");

const comment = (id: number, paraId: string, text: string) =>
  `<w:comment w:id="${id}" w:author="Bob" w:date="${DATE}"><w:p w14:paraId="${paraId}"><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`;

const PARTS: Record<string, string> = {
  "word/comments.xml": comment(5, "0000000A", "root") + comment(6, "0000000B", "reply"),
  "word/commentsExtended.xml":
    '<w15:commentEx w15:paraId="0000000A" w15:done="0"/><w15:commentEx w15:paraId="0000000B" w15:paraIdParent="0000000A" w15:done="0"/>',
  "word/commentsIds.xml":
    '<w16cid:commentId w16cid:paraId="0000000A" w16cid:durableId="1111AAAA"/><w16cid:commentId w16cid:paraId="0000000B" w16cid:durableId="2222BBBB"/>',
};

export const PLAIN_PARAGRAPH = "p3";
export const ROOT_COMMENT = "5";

export async function reviewHarness(path: string, worker: DocxWorker) {
  return createHarness(path, worker, await worker.build(BODY, PARTS));
}

export function revisionOf(model: DocxModel, kind: string): DocxRevision {
  const found = (model.revisions ?? []).find((item) => item.kind === kind);
  if (!found) throw new Error(`no ${kind} revision`);
  return found;
}
