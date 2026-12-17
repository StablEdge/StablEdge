/**
 * docx ChangeSet 里批注 / 修订类 op 的分派（DOM 写入路径）。
 *
 * 走这里的 op：docx_replace_paragraph_text 带 tracked、docx_accept_revision / docx_reject_revision、
 * docx_accept_all_revisions / docx_reject_all_revisions、docx_add_comment / docx_reply_comment /
 * docx_update_comment / docx_set_comment_done / docx_delete_comment、docx_replace_range（跨段替换，
 * 直接改与修订两种写法都走这里，见 docx-range-edit.mjs）。其余 op（不带 tracked 的改段落文字）
 * 仍走原来的字符串路径，字节级行为不变。
 *
 * 每个 op：用当前 document.xml 串解析 DOM、建偏移定位器，按需扫描修订汇总（与 inspect 同口径），
 * 有改动才序列化回串——下一个 op 的偏移总是对应最新内容。整批结束由 commit 做写后校验并写回 zip；
 * 校验不过抛 OFFICE_WRITE_VALIDATION_FAILED，整批不产出新文件。
 */
import { DOCUMENT_XML } from "./docx-constants.mjs";
import { elementLocator, parseXml, serializeXml } from "./docx-dom.mjs";
import { scanReview } from "./docx-review-locate.mjs";
import { createReviewSession } from "./docx-review-session.mjs";
import { trackedReplaceParagraphText } from "./docx-tracked-edit.mjs";
import { replaceRange } from "./docx-range-edit.mjs";
import { applyAllRevisions, applyRevisionOp } from "./docx-revision-ops.mjs";
import { addComment, deleteComment, replyComment, setCommentDone, updateComment } from "./docx-comments-write.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

const HANDLERS = Object.freeze({
  docx_replace_paragraph_text: trackedReplaceParagraphText,
  docx_accept_revision: (ctx, op) => applyRevisionOp(ctx, op, true),
  docx_reject_revision: (ctx, op) => applyRevisionOp(ctx, op, false),
  docx_accept_all_revisions: (ctx, op) => applyAllRevisions(ctx, op, true),
  docx_reject_all_revisions: (ctx, op) => applyAllRevisions(ctx, op, false),
  docx_add_comment: addComment,
  docx_reply_comment: replyComment,
  docx_update_comment: updateComment,
  docx_set_comment_done: setCommentDone,
  docx_delete_comment: deleteComment,
  docx_replace_range: replaceRange,
});

/** op 是否走 DOM 写入路径：新 op，或带 tracked 的 docx_replace_paragraph_text。 */
export function isReviewOp(op) {
  if (op?.kind === "docx_replace_paragraph_text") return op.tracked !== undefined && op.tracked !== null;
  return typeof op?.kind === "string" && Object.hasOwn(HANDLERS, op.kind);
}

function parseDocument(docXml) {
  try {
    return parseXml(docXml, DOCUMENT_XML);
  } catch (error) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `cannot edit comments or revisions: ${error?.message ?? error}`);
  }
}

/** 一次 ChangeSet 一个 writer；会话（部件缓存、w:id 分配）在第一个批注 / 修订 op 时才建。 */
export function createReviewWriter(zip) {
  let session = null;
  return {
    get used() {
      return session !== null;
    },
    /** 应用一个 op，返回新的 document.xml 串（没改动时原样返回）。 */
    async apply(docXml, op) {
      session ??= await createReviewSession(zip, docXml);
      const doc = parseDocument(docXml);
      let scan = null;
      const ctx = {
        doc,
        docXml,
        locate: elementLocator(docXml, doc),
        ids: session.ids,
        session,
        get scan() {
          scan ??= scanReview(docXml);
          return scan;
        },
      };
      const changed = await HANDLERS[op.kind](ctx, op);
      return changed ? serializeXml(doc) : docXml;
    },
    /** 写后校验并把改过的部件（含 document.xml）写回 zip。 */
    async commit(docXml) {
      await session.commit(docXml);
    },
  };
}
