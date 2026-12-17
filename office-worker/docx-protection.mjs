/**
 * 文档编辑保护兜底（word/settings.xml 的 w:documentProtection）。
 *
 * 只认「强制执行」的保护：w:enforcement 为 1 / true / on，且 w:edit 写了、不是 none。
 * 所有 docx 写入 op 在 applyDocxChangeSet 入口按整批检查（与前端 docxEditPolicy 同口径）：
 *   comments        只放行批注类 op；
 *   trackedChanges  放行批注类 op 与写成修订的改文字（docx_replace_paragraph_text / docx_replace_range 带 tracked），
 *                   拦接受 / 拒绝修订；
 *   readOnly、forms 与不认识的类型  一律拦；不认识的 op 在有保护时也拦。
 * 被拦时抛 OFFICE_DOC_PROTECTED，错误信息带「复制一份去掉保护的副本再改」的提示。
 * 去掉保护只给「生成副本」用（unprotectedDocxCopy，宿主写到新文件，原文件不动），不是 ChangeSet op。
 */
import JSZip from "jszip";
import { SETTINGS_XML } from "./docx-constants.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { toBuffer } from "./docx-xml.mjs";
import { ZIP_GENERATE_OPTIONS, ZIP_PART_OPTIONS } from "./zip-options.mjs";

const PROTECTION_TAG_RE = /<w:documentProtection\b[^>]*>/;
const PROTECTION_ELEMENT_RE =
  /<w:documentProtection\b[^>]*\/>|<w:documentProtection\b[^>]*>[\s\S]*?<\/w:documentProtection>/g;
const ENFORCED_VALUES = new Set(["1", "true", "on"]);
const EDIT_NONE = "none";
const EDIT_COMMENTS = "comments";
const EDIT_TRACKED = "trackedChanges";

const COMMENT_OPS = new Set([
  "docx_add_comment",
  "docx_reply_comment",
  "docx_update_comment",
  "docx_set_comment_done",
  "docx_delete_comment",
]);
/** 能写成修订的改文字 op：带 tracked 时在「仅修订」保护下放行。 */
const TRACKABLE_OPS = new Set(["docx_replace_paragraph_text", "docx_replace_range"]);

/** 给 Agent / 用户看的出路：只能在副本里改，原文件的保护不动。 */
const COPY_HINT =
  "To edit it anyway, make an unprotected copy first (the editor's \"Make a copy to edit\" button creates one next to the original) and edit the copy; only do this with the user's consent, and never remove the protection from the original";

function attr(tag, name) {
  return tag.match(new RegExp(`\\bw:${name}="([^"]*)"`))?.[1] ?? "";
}

/** settings.xml 串 → 强制执行中的保护类型（w:edit 原值）；没有保护或未强制时返回 null。 */
export function enforcedProtection(settingsXml) {
  const tag = String(settingsXml ?? "").match(PROTECTION_TAG_RE)?.[0];
  if (!tag) return null;
  if (!ENFORCED_VALUES.has(attr(tag, "enforcement").toLowerCase())) return null;
  const edit = attr(tag, "edit");
  return edit && edit !== EDIT_NONE ? edit : null;
}

const isTracked = (op) => op?.tracked !== undefined && op?.tracked !== null;

/** 保护类型 edit 下这个 op 能不能写（edit 为 null 表示没有保护，全部放行）。 */
export function opAllowedUnder(edit, op) {
  if (!edit) return true;
  const kind = op?.kind;
  if (COMMENT_OPS.has(kind)) return edit === EDIT_COMMENTS || edit === EDIT_TRACKED;
  if (TRACKABLE_OPS.has(kind)) return edit === EDIT_TRACKED && isTracked(op);
  return false;
}

function protectedError(edit, kind) {
  return new OfficeWorkerError(
    OFFICE_WORKER_ERROR.DOC_PROTECTED,
    `document is protected (w:edit="${edit}"); ${kind ?? "this change"} is not allowed by the protection. ${COPY_HINT}`,
  );
}

/** 整批检查：任何一个 op 不被保护允许就整批拒绝（写入前调用，不产出新文件）。 */
export function assertChangeSetAllowed(settingsXml, ops) {
  const edit = enforcedProtection(settingsXml);
  if (!edit) return;
  const blocked = ops.find((op) => !opAllowedUnder(edit, op));
  if (blocked) throw protectedError(edit, blocked?.kind);
}

/** 单个 op 的检查（跨段替换内部再兜一次）；tracked 表示本次写成修订。 */
export async function assertEditAllowed(session, { tracked }) {
  const edit = enforcedProtection(await session.read(SETTINGS_XML));
  if (!edit) return;
  if (edit === EDIT_TRACKED && tracked) return;
  throw protectedError(edit, "docx_replace_range");
}

/** settings.xml 串去掉所有 w:documentProtection 元素（其余设置原样保留）。 */
export function stripDocumentProtection(settingsXml) {
  return String(settingsXml ?? "").replace(PROTECTION_ELEMENT_RE, "");
}

/**
 * worker 方法 docx.unprotectedCopy：返回去掉编辑保护后的整份字节，供宿主写成新的副本文件。
 * 没有 settings.xml 或里面没有保护时原样返回输入字节。加密（打开密码）的文件不是 zip，照常报错。
 */
export async function unprotectedDocxCopy(params) {
  const input = toBuffer(params.docx_base64);
  const zip = await JSZip.loadAsync(input);
  const settings = await zip.file(SETTINGS_XML)?.async("string");
  if (!settings || !PROTECTION_TAG_RE.test(settings)) return { docx_base64: input.toString("base64") };
  zip.file(SETTINGS_XML, stripDocumentProtection(settings), ZIP_PART_OPTIONS);
  const out = await zip.generateAsync(ZIP_GENERATE_OPTIONS);
  return { docx_base64: out.toString("base64") };
}
