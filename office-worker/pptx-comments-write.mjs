/**
 * PPT 批注 op 的分派：pptx_add_comment / pptx_reply_comment / pptx_update_comment /
 * pptx_set_comment_done / pptx_delete_comment。
 *
 * 格式：新增时跟随文件里已有的批注格式（新版或两种都有 → 新版；只有经典 → 经典；都没有 →
 * PPTX_COMMENT_NEW_FORMAT）；其余 op 按 comment_id 在本页哪种部件里找到就用哪种。
 * 同批所有 op 共用一个包会话，最后一次写回；任何一条失败整批不产出。
 */
import { PPTX_OP } from "./pptx-constants.mjs";
import { PPTX_COMMENT_FORMAT, PPTX_COMMENT_NEW_FORMAT } from "./pptx-comments-constants.mjs";
import { localIsoMillis, shapeOffsetEmu } from "./pptx-comments-dom.mjs";
import { commentNotFound, commentOpInvalid, commentOpUnsupported } from "./pptx-comments-errors.mjs";
import { legacyWriter } from "./pptx-comments-legacy.mjs";
import { modernWriter } from "./pptx-comments-modern.mjs";
import { presentFormat } from "./pptx-comments-read.mjs";
import { notFound, slidePart } from "./pptx-locate.mjs";
import { createPackageSession } from "./pptx-package.mjs";

const COMMENT_OPS = new Set([
  PPTX_OP.ADD_COMMENT,
  PPTX_OP.REPLY_COMMENT,
  PPTX_OP.UPDATE_COMMENT,
  PPTX_OP.SET_COMMENT_DONE,
  PPTX_OP.DELETE_COMMENT,
]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;
const WRITERS = [modernWriter, legacyWriter];

export function isCommentOp(op) {
  return COMMENT_OPS.has(op?.kind);
}

function requireText(op, field) {
  const value = op?.[field];
  if (typeof value !== "string" || !value.trim()) throw commentOpInvalid(`${op?.kind}.${field} must be a non-empty string`);
  return value;
}

function stampOf(op) {
  const date = op.date ?? localIsoMillis();
  if (typeof date !== "string" || !ISO_DATE_RE.test(date)) {
    throw commentOpInvalid(`${op.kind}.date must be an ISO 8601 date-time, got ${JSON.stringify(date)}`);
  }
  return { author: requireText(op, "author"), date };
}

async function newCommentWriter(session, names) {
  const present = await presentFormat(session, names);
  if (present === PPTX_COMMENT_FORMAT.MODERN || present === PPTX_COMMENT_FORMAT.MIXED) return modernWriter;
  if (present === PPTX_COMMENT_FORMAT.LEGACY) return legacyWriter;
  return PPTX_COMMENT_NEW_FORMAT === PPTX_COMMENT_FORMAT.MODERN ? modernWriter : legacyWriter;
}

async function writerOf(session, part, commentId) {
  for (const writer of WRITERS) if (await writer.has(session, part, commentId)) return writer;
  throw commentNotFound(commentId);
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** 新批注位置（EMU，相对幻灯片左上角）：显式坐标 > 对象左上角 > 幻灯片左上角。 */
async function positionOf(session, part, op) {
  if (isNumber(op.x_emu) && isNumber(op.y_emu)) return { x: op.x_emu, y: op.y_emu };
  if (op.shape_id !== undefined && op.shape_id !== null) {
    const at = shapeOffsetEmu((await session.read(part)) ?? "", op.shape_id);
    if (!at) throw notFound(`shape_id ${op.shape_id} not found on slide`);
    return at;
  }
  return { x: 0, y: 0 };
}

const HANDLERS = {
  async [PPTX_OP.ADD_COMMENT](session, names, part, op) {
    const writer = await newCommentWriter(session, names);
    const pos = await positionOf(session, part, op);
    await writer.add(session, part, { ...stampOf(op), text: requireText(op, "text"), pos });
  },
  async [PPTX_OP.REPLY_COMMENT](session, _names, part, op) {
    const parentId = requireText(op, "parent_id");
    const writer = await writerOf(session, part, parentId);
    await writer.reply(session, part, { ...stampOf(op), text: requireText(op, "text"), parentId });
  },
  async [PPTX_OP.UPDATE_COMMENT](session, _names, part, op) {
    const commentId = requireText(op, "comment_id");
    const writer = await writerOf(session, part, commentId);
    await writer.update(session, part, { commentId, text: requireText(op, "text"), date: op.date ?? null });
  },
  async [PPTX_OP.SET_COMMENT_DONE](session, _names, part, op) {
    const commentId = requireText(op, "comment_id");
    if (typeof op.done !== "boolean") throw commentOpInvalid(`${op.kind}.done must be a boolean`);
    const writer = await writerOf(session, part, commentId);
    if (!writer.setDone) {
      throw commentOpUnsupported("classic (legacy) PowerPoint comments have no resolved state; only modern comments can be resolved");
    }
    await writer.setDone(session, part, { commentId, done: op.done });
  },
  async [PPTX_OP.DELETE_COMMENT](session, _names, part, op) {
    const commentId = requireText(op, "comment_id");
    const writer = await writerOf(session, part, commentId);
    await writer.remove(session, part, commentId);
  },
};

/**
 * 在 zip 上依次执行批注 op（names：slideNames(zip)，slide_index 口径与文字 op 一致）。
 * 幻灯片 XML 的文字改动应已写回 zip（新版批注会在幻灯片 p:extLst 里登记部件）。
 */
export async function applyCommentOps(zip, names, ops) {
  if (ops.length === 0) return;
  const session = createPackageSession(zip);
  for (const op of ops) {
    const part = slidePart(names, op.slide_index);
    await HANDLERS[op.kind](session, names, part, op);
  }
  session.commit();
}
