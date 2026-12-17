import type { DocxRevision, DocxRevisionTarget, OfficeOp } from "../../../../generated/commands";
import type { OfficeSaveResult } from "../../../office-save/officeSaveService";
import type { OfficeSaveOutcome } from "../../../office-save/useOfficeEditSession";
import { toWireId } from "../../model/docxIdentity";
import type { DocxModel } from "../../model/docxModel";

/**
 * 接受 / 拒绝修订与批注操作的「立即写入」流程（纯逻辑，依赖注入，便于单测）：
 *
 * 1. 冲突检查：磁盘内容与编辑器基线不一致（外部程序或对话改过）→ 中止，不发 op。
 * 2. 版本点：基线字节的哈希不在版本记录里 → 先用空 ChangeSet 写一次（内容等价），让写入前状态可恢复。
 * 3. 有未保存的文字修改 → 先自动保存；失败则整个操作中止。
 * 4. 逐条接受 / 拒绝按最新 inspect 重新匹配修订取 key（同批前面的写入会让 key 错位）。
 * 5. 单个 op 写入 → 按写出的磁盘内容重新解析，界面以磁盘为准。
 *
 * model 里的段落 / 块 id 是稳定 key（docxIdentity），发往 worker 的 op 用线上位置 id：按本次写入的基线 model 翻译。
 */

export const DOCX_REVIEW_FAILURE = {
  CONFLICT: "conflict",
  VERSION_FAILED: "versionFailed",
  SAVE_FAILED: "saveFailed",
  NOT_FOUND: "notFound",
  WRITE_FAILED: "writeFailed",
  RELOAD_FAILED: "reloadFailed",
} as const;
export type DocxReviewFailure = (typeof DOCX_REVIEW_FAILURE)[keyof typeof DOCX_REVIEW_FAILURE];

type RevisionIntent =
  | { kind: "accept"; revision: DocxRevision }
  | { kind: "reject"; revision: DocxRevision };

export type DocxReviewIntent =
  | RevisionIntent
  | { kind: "acceptAll" }
  | { kind: "rejectAll" }
  | {
      kind: "addComment";
      paragraphId: string;
      start: number;
      end: number;
      text: string;
      author: string;
    }
  | { kind: "reply"; parentId: string; text: string; author: string }
  | { kind: "resolve"; commentId: string; done: boolean }
  | { kind: "deleteComment"; commentId: string };

/** 一次写入的前后字节（撤销栈据此逐字节写回）；自动保存不在这里报，由编辑会话的 onSaved 登记。 */
export interface DocxReviewWrite {
  label: DocxReviewIntent["kind"];
  before: string;
  after: string;
}

export type DocxReviewOutcome =
  | { ok: true; checkpointed: boolean }
  | { ok: false; reason: DocxReviewFailure; detail?: string; error?: unknown };

/** 编辑会话的读写口：取值用函数，保证自动保存后读到的是最新状态。 */
export interface DocxReviewSessionPort {
  flush: () => Promise<void>;
  isDirty: () => boolean;
  baseDataUrl: () => string | null;
  /** 当前基线对应的 inspect 结果（只在基线没换时用来取 key）。 */
  original: () => DocxModel | null;
  save: () => Promise<OfficeSaveOutcome>;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: DocxModel) => void;
}

export interface DocxReviewDeps {
  readDisk: () => Promise<string>;
  /** 版本记录里各版本写后内容的哈希（office_version_list_all 的 afterHash）。 */
  versionHashes: () => Promise<readonly string[]>;
  hash: (dataUrl: string) => Promise<string>;
  write: (
    dataUrl: string,
    ops: OfficeOp[],
    onWritten: (result: OfficeSaveResult) => void,
  ) => Promise<OfficeSaveResult>;
  /** 解析并发 key；hint 是内容与这份字节相同或相近的上一个 model（docxIdentity.assignDocxKeys）。 */
  inspect: (dataUrl: string, hint?: DocxModel | null) => Promise<DocxModel>;
}

const HASH_ALGORITHM = "SHA-256";
const HEX_RADIX = 16;
const BYTE_HEX_WIDTH = 2;

function payloadOf(dataUrl: string): string {
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

/** 两个 data URL 的字节是否相同（只比 base64 正文，前缀的 MIME 写法不同不算）。 */
export function sameDataUrlBytes(a: string, b: string): boolean {
  return payloadOf(a) === payloadOf(b);
}

const fail = (reason: DocxReviewFailure, error?: unknown, detail?: string): DocxReviewOutcome => ({
  ok: false,
  reason,
  error,
  detail,
});

/** 同一处修订：种类、w:id、作者、日期、位置都相同（key 会随前面的写入变化，不参与比较）。 */
function sameRevision(a: DocxRevision, b: DocxRevision): boolean {
  return (
    a.kind === b.kind &&
    a.id === b.id &&
    (a.author ?? "") === (b.author ?? "") &&
    (a.date ?? null) === (b.date ?? null) &&
    (a.blockId ?? null) === (b.blockId ?? null) &&
    (a.paragraphId ?? null) === (b.paragraphId ?? null) &&
    (a.rowId ?? null) === (b.rowId ?? null) &&
    (a.cellId ?? null) === (b.cellId ?? null) &&
    (a.sectionIndex ?? null) === (b.sectionIndex ?? null)
  );
}

export function findLatestRevision(
  revisions: readonly DocxRevision[] | null | undefined,
  wanted: DocxRevision,
): DocxRevision | undefined {
  const candidates = (revisions ?? []).filter((item) => sameRevision(item, wanted));
  return candidates.find((item) => item.key === wanted.key) ?? candidates[0];
}

/** 顶层块 key 翻成基线里的线上 id；嵌套 id（单元格、文本框里的段落）本来就是线上 id，原样返回。 */
function wireOf(base: DocxModel | null, id: string): string {
  return (base && toWireId(base, id)) ?? id;
}

/**
 * inspect 的修订项 → 写入目标：只带有值的位置字段；不带 run_ids（加批注会切 run，run id 会失配）。
 * base 是修订所在的 model：block_id / paragraph_id 按它从 key 翻回线上 id。
 */
export function revisionTargetOf(
  revision: DocxRevision,
  base: DocxModel | null = null,
): DocxRevisionTarget {
  const target: DocxRevisionTarget = {
    key: revision.key,
    revision_kind: revision.kind,
    author: revision.author ?? "",
    date: revision.date ?? null,
    id: revision.id,
  };
  if (revision.blockId != null) target.block_id = wireOf(base, revision.blockId);
  if (revision.paragraphId != null) target.paragraph_id = wireOf(base, revision.paragraphId);
  if (revision.rowId != null) target.row_id = revision.rowId;
  if (revision.cellId != null) target.cell_id = revision.cellId;
  if (revision.sectionIndex != null) target.section_index = revision.sectionIndex;
  if (revision.moveName != null) target.move_name = revision.moveName;
  return target;
}

/** 不依赖修订 key 的 op（批注、全部接受 / 拒绝）。 */
function plainOpOf(
  intent: Exclude<DocxReviewIntent, RevisionIntent>,
  base: DocxModel | null,
): OfficeOp {
  switch (intent.kind) {
    case "acceptAll":
      return { kind: "docx_accept_all_revisions" };
    case "rejectAll":
      return { kind: "docx_reject_all_revisions" };
    case "addComment":
      return {
        kind: "docx_add_comment",
        paragraph_id: wireOf(base, intent.paragraphId),
        start: intent.start,
        end: intent.end,
        text: intent.text,
        author: intent.author,
      };
    case "reply":
      return {
        kind: "docx_reply_comment",
        parent_id: intent.parentId,
        text: intent.text,
        author: intent.author,
      };
    case "resolve":
      return { kind: "docx_set_comment_done", comment_id: intent.commentId, done: intent.done };
    case "deleteComment":
      return { kind: "docx_delete_comment", comment_id: intent.commentId };
  }
}

/** 写入前的版本点：基线已在版本记录里就不再写。返回之后应作为基线的 data URL。 */
async function ensureVersionPoint(
  base: string,
  session: DocxReviewSessionPort,
  deps: DocxReviewDeps,
): Promise<{ base: string; checkpointed: boolean }> {
  const [hash, recorded] = await Promise.all([deps.hash(base), deps.versionHashes()]);
  if (recorded.includes(hash)) return { base, checkpointed: false };
  const point = await deps.write(base, [], session.noteWritten);
  session.rebase(point.dataUrl);
  return { base: point.dataUrl, checkpointed: true };
}

export async function runDocxReviewIntent(
  intent: DocxReviewIntent,
  session: DocxReviewSessionPort,
  deps: DocxReviewDeps,
  onWrite?: (write: DocxReviewWrite) => void,
): Promise<DocxReviewOutcome> {
  await session.flush();
  const initialBase = session.baseDataUrl();
  if (!initialBase) return fail(DOCX_REVIEW_FAILURE.WRITE_FAILED);
  try {
    if (payloadOf(await deps.readDisk()) !== payloadOf(initialBase)) {
      return fail(DOCX_REVIEW_FAILURE.CONFLICT);
    }
  } catch (error) {
    return fail(DOCX_REVIEW_FAILURE.WRITE_FAILED, error);
  }

  let point: { base: string; checkpointed: boolean };
  try {
    point = await ensureVersionPoint(initialBase, session, deps);
  } catch (error) {
    return fail(DOCX_REVIEW_FAILURE.VERSION_FAILED, error);
  }
  const { checkpointed } = point;
  let base = point.base;

  if (session.isDirty()) {
    const saved = await session.save();
    if (!saved.ok) return fail(DOCX_REVIEW_FAILURE.SAVE_FAILED, undefined, saved.error);
    if (saved.result) base = saved.result.dataUrl;
  }

  let op: OfficeOp;
  let latest: DocxModel | null = session.original();
  if (intent.kind === "accept" || intent.kind === "reject") {
    const current = base === initialBase ? latest : null;
    try {
      // 版本点 / 自动保存换了字节：重新解析（这份字节的 key 已登记，解析出的 key 与界面一致）。
      latest = current ?? (await deps.inspect(base, latest));
    } catch (error) {
      return fail(DOCX_REVIEW_FAILURE.RELOAD_FAILED, error);
    }
    const found = findLatestRevision(latest.revisions, intent.revision);
    if (!found) return fail(DOCX_REVIEW_FAILURE.NOT_FOUND);
    const target = revisionTargetOf(found, latest);
    op =
      intent.kind === "accept"
        ? { kind: "docx_accept_revision", ...target }
        : { kind: "docx_reject_revision", ...target };
  } else {
    // 版本点内容等价、自动保存只改段落文字（结构变了的保存会按磁盘重新解析）：original 的线上 id 仍然对。
    op = plainOpOf(intent, latest);
  }

  let result: OfficeSaveResult;
  try {
    result = await deps.write(base, [op], session.noteWritten);
  } catch (error) {
    return fail(DOCX_REVIEW_FAILURE.WRITE_FAILED, error);
  }
  // 写入已落盘：即使随后重新解析失败也要入栈，否则这一步撤销不了。
  onWrite?.({ label: intent.kind, before: base, after: result.dataUrl });
  try {
    // 新字节没登记过：以写入前的 model 作 hint 沿用 key。
    session.rebase(result.dataUrl, await deps.inspect(result.dataUrl, latest));
  } catch (error) {
    session.rebase(result.dataUrl);
    return fail(DOCX_REVIEW_FAILURE.RELOAD_FAILED, error);
  }
  return { ok: true, checkpointed };
}

/** data URL 字节的 SHA-256（小写十六进制），与宿主 office_version::content_hash 同口径。 */
export async function dataUrlSha256(dataUrl: string): Promise<string> {
  const binary = atob(payloadOf(dataUrl));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const digest = await crypto.subtle.digest(HASH_ALGORITHM, bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(HEX_RADIX).padStart(BYTE_HEX_WIDTH, "0"),
  ).join("");
}
