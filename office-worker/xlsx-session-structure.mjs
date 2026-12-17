/**
 * 会话里的结构类 op（scope=parts）和快照回滚 xlsx_session_restore（附录 A.7 / 4.2，批 2）。
 *
 * 一批里只要有结构类 op（或就是一个回滚），整批走这里：
 * 1. 先记快照：部件覆盖表（浅拷贝，Buffer 不会被原地改）、表清单、当前草稿对象。
 * 2. 草稿里的改值先写进表 XML（含公式的新缓存值），草稿摘下来（快照里留的是它，之后不再改）；
 *    本批改值 op 落到新草稿上，每个结构类 op 前再写一次，结构类 op 经 sessionParts 改部件。这样插删行列、排序看到的是含草稿的内容，和按路径保存的处理顺序一致。
 * 3. 反向 op 是 `{ kind: "xlsx_session_restore", snapshot }`：把会话整个换回快照（部件、表清单、草稿）。
 *    回滚本身也记一份快照，反向还是回滚。快照只用一次，每个会话最多留 MAX_SESSION_SNAPSHOTS 份，
 *    更早的回滚报 OFFICE_OP_INVALID（前端按撤销失败处理）。保存（换底稿）后全部作废。
 * 4. 中途任何一个 op 失败：换回快照，整批不生效。
 * 5. 回包不给补丁：改到的表全部列进 layoutChanged，前端重取布局、整表作废块。
 *    处理器声明了 recalcAfter 的，新草稿把全簿公式标脏，读到时现算（超过 MAX_RECALC_FORMULAS 个不标）。
 */

import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { cellKey, keyCol, keyRow } from "./xlsx-deps.mjs";
import { applyDraftOps } from "./xlsx-draft-ops.mjs";
import "./xlsx-op-kinds.mjs";
import { XLSX_OP_SCOPE, lookupXlsxOp, requireXlsxOp, withOpIndex } from "./xlsx-op-registry.mjs";
import { INPUT_KIND } from "./xlsx-range-input.mjs";
import { toPartData } from "./xlsx-parts.mjs";
import { rewriteSheetRows } from "./xlsx-save-rows.mjs";
import { partOverrides, readPart, replacePart, takeNewStyles } from "./xlsx-session.mjs";
import { parseStylesXml } from "./xlsx-styles-read.mjs";
import { MAX_RECALC_FORMULAS } from "./xlsx-write-recalc.mjs";
import { findSheet } from "./xlsx-write-sheet.mjs";
import { WORKBOOK_PATH, WORKBOOK_RELS_PATH, workbookSheets } from "./xlsx-xml.mjs";

export const XLSX_SESSION_RESTORE = "xlsx_session_restore";
export const MAX_SESSION_SNAPSHOTS = 64;

const STYLES_PATH = "xl/styles.xml";
const VISIBLE = "visible";

/** session → { next, items: Map<id, snapshot> }（Map 按插入顺序，超上限丢最早的）。 */
const stores = new WeakMap();

function storeOf(session) {
  let store = stores.get(session);
  if (!store) stores.set(session, (store = { next: 1, items: new Map() }));
  return store;
}

/** 换底稿、关会话时调用：旧快照对不上新底稿。 */
export function dropSnapshots(session) {
  stores.delete(session);
}

function isRestore(op) {
  return op?.kind === XLSX_SESSION_RESTORE;
}

/** 这一批要不要走结构类路径：有回滚或有 scope=parts 的 op。不认识的 kind 交给后面带下标报错。 */
export function isStructuralBatch(ops) {
  return (Array.isArray(ops) ? ops : []).some(
    (op) => isRestore(op) || lookupXlsxOp(op?.kind)?.scope === XLSX_OP_SCOPE.PARTS,
  );
}

function nested(map, key) {
  let inner = map.get(key);
  if (!inner) map.set(key, (inner = new Map()));
  return inner;
}

/** 结构类处理器用的 XlsxParts，建在会话的 readPart / replacePart 上；记下改过哪些部件。 */
export function sessionParts(session, touched = new Set()) {
  const overrides = partOverrides(session);
  const inZip = (name) => session.zip?.entries.has(name) ?? false;
  const parts = {
    read(name) {
      const data = readPart(session, name);
      return data === null ? null : data.toString("utf8");
    },
    readBytes(name) {
      return readPart(session, name);
    },
    write(name, data) {
      // Buffer / Uint8Array 原样存（插图），其余按文本
      replacePart(session, name, toPartData(data));
      touched.add(name);
    },
    remove(name) {
      if (!parts.has(name)) return;
      replacePart(session, name, null);
      touched.add(name);
    },
    has(name) {
      return overrides.has(name) ? overrides.get(name) !== null : inZip(name);
    },
    names() {
      const names = session.zip ? [...session.zip.entries.keys()].filter((name) => parts.has(name)) : [];
      for (const [name, value] of overrides) if (value !== null && !inZip(name)) names.push(name);
      return names;
    },
    sheets() {
      const list = workbookSheets(parts.read(WORKBOOK_PATH) ?? "", parts.read(WORKBOOK_RELS_PATH) ?? "");
      return list.map((sheet) => ({ sheetId: String(sheet.sheetId), name: sheet.name, part: sheet.path }));
    },
    sheetPart(sheetId) {
      return parts.sheets().find((sheet) => sheet.sheetId === String(sheetId))?.part ?? null;
    },
  };
  return parts;
}

function takeSnapshot(session, draft) {
  return { parts: new Map(partOverrides(session)), sheets: session.sheets.map((sheet) => ({ ...sheet })), draft };
}

/**
 * 换回快照：逐个换回不同的部件，再换表清单、挂回草稿。返回涉及的表。
 * 换部件期间表清单取新旧并集：replacePart 按表清单找表作废缓存，两边的表都要作废到。
 */
function applySnapshot(session, snapshot, drafts) {
  const union = new Map([...snapshot.sheets, ...session.sheets].map((sheet) => [sheet.sheetId, { ...sheet }]));
  const affected = new Set(union.keys());
  drafts.detach(session);
  session.sheets = [...union.values()];
  const current = partOverrides(session);
  for (const name of new Set([...current.keys(), ...snapshot.parts.keys()])) {
    if (snapshot.parts.has(name)) {
      if (current.get(name) !== snapshot.parts.get(name)) replacePart(session, name, snapshot.parts.get(name));
      continue;
    }
    // 快照里没覆盖这个部件：先按 zip 原样替换一次（触发缓存作废），再从覆盖表拿掉
    replacePart(session, name, session.zip?.entries.has(name) ? session.zip.read(name) : null);
    current.delete(name);
  }
  session.sheets = snapshot.sheets.map((sheet) => ({ ...sheet }));
  drafts.attach(session, snapshot.draft);
  return affected;
}

/** 草稿里的改值和公式新值写进表 XML。返回写过的表。 */
export function flushDraft(session, draft) {
  const written = [];
  if (!draft || draft.isEmpty) return written;
  const sheetIds = new Set([...draft.edits.keys(), ...draft.results.keys(), ...draft.stale.keys()]);
  for (const sheetId of sheetIds) {
    const edits = new Map();
    const formulas = new Set([...(draft.results.get(sheetId)?.keys() ?? []), ...(draft.stale.get(sheetId) ?? [])]);
    for (const [key, edit] of draft.edits.get(sheetId) ?? []) {
      nested(edits, keyRow(key)).set(keyCol(key), draft.inputForWrite(sheetId, key, edit));
      if (edit.input.kind === INPUT_KIND.FORMULA) formulas.add(key);
    }
    const cached = new Map();
    for (const key of formulas) {
      const { v } = draft.resultOf(sheetId, key);
      if (v !== "" && v !== undefined) nested(cached, keyRow(key)).set(keyCol(key), String(v));
    }
    if (edits.size === 0 && cached.size === 0) continue;
    const part = session.sheets.find((sheet) => sheet.sheetId === sheetId)?.path;
    const xml = part ? readPart(session, part) : null;
    if (xml === null) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.SHEET_NOT_FOUND, `sheet part missing: ${sheetId}`);
    const result = rewriteSheetRows(xml.toString("utf8"), { edits, cached });
    if (result.changed) {
      replacePart(session, part, result.xml);
      written.push(sheetId);
    }
  }
  return written;
}

/** 增删、改名表之后按 workbook.xml 重排表清单；表的可见性沿用原来的（没有改可见性的 op）。 */
function refreshSheets(session, parts) {
  const old = new Map(session.sheets.map((sheet) => [sheet.sheetId, sheet]));
  session.sheets = parts.sheets().map((sheet, index) => ({
    sheetId: sheet.sheetId,
    name: sheet.name,
    path: sheet.part,
    index,
    visibility: old.get(sheet.sheetId)?.visibility ?? VISIBLE,
  }));
}

/** 改过 styles.xml：新增的样式接到 session.styles 后面，回包经 takeNewStyles 发给前端。 */
function appendNewStyles(session, parts) {
  const parsed = parseStylesXml(parts.read(STYLES_PATH) ?? "");
  if (parsed.xfs.length <= session.styles.length) return;
  const empty = Object.fromEntries(Object.keys(session.styles[0] ?? {}).map((field) => [field, null]));
  const added = parsed.xfs.slice(session.styles.length).map((style) => ({ ...empty, ...style }));
  session.styles = [...session.styles, ...added];
}

/** recalcAfter：新草稿把全簿公式标脏，读到时现算。公式太多就不标（沿用文件里的缓存值）。 */
function markAllFormulasStale(session, draft) {
  const targets = [];
  for (const { sheetId } of session.sheets) {
    draft.adapter.forEachFormula(sheetId, (r, c) => targets.push({ sheetId, key: cellKey(r, c) }));
    if (targets.length > MAX_RECALC_FORMULAS) return;
  }
  for (const { sheetId, key } of targets) draft.markStale(sheetId, key);
}

function sheetListKey(sheets) {
  return JSON.stringify(sheets.map((sheet) => [sheet.sheetId, sheet.name]));
}

function restoreTarget(session, ops) {
  if (ops.length !== 1) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${XLSX_SESSION_RESTORE} must be the only op in a batch`);
  }
  const id = Number(ops[0].snapshot);
  const store = storeOf(session);
  const snapshot = store.items.get(id);
  if (!snapshot) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `xlsx session snapshot ${ops[0].snapshot} is gone`);
  }
  store.items.delete(id);
  return snapshot;
}

function keepSnapshot(session, snapshot) {
  const store = storeOf(session);
  const id = store.next;
  store.next += 1;
  store.items.set(id, snapshot);
  while (store.items.size > MAX_SESSION_SNAPSHOTS) store.items.delete(store.items.keys().next().value);
  return id;
}

/** 依次跑一批 op（改值落草稿、结构类改部件）。返回 { affected, sheetsChanged, recalc }。 */
async function runOps(session, env, ops) {
  const touched = new Set();
  const parts = sessionParts(session, touched);
  const ctx = { resolveSheetId: (ref) => findSheet(parts.sheets(), ref).sheetId };
  const affected = new Set();
  let sheetsChanged = false;
  let recalc = false;
  // 快照里的草稿对象不能再被改：先写进表 XML 摘下来，本批的改值 op 都落到新草稿上
  for (const sheetId of flushDraft(session, env.drafts.peek(session))) affected.add(sheetId);
  env.drafts.detach(session);
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    const handler = withOpIndex(index, () => requireXlsxOp(op));
    if (handler.scope === XLSX_OP_SCOPE.CELLS) {
      await env.ensureSources(session);
      const { changed } = withOpIndex(index, () => applyDraftOps(env.drafts.ensure(session), [op]));
      for (const sheetId of changed.keys()) affected.add(sheetId);
      continue;
    }
    for (const sheetId of flushDraft(session, env.drafts.peek(session))) affected.add(sheetId);
    env.drafts.detach(session);
    let result;
    try {
      result = await handler.apply(parts, op, ctx);
    } catch (error) {
      if (error instanceof OfficeWorkerError) error.message = `ops[${index}]: ${error.message}`;
      throw error;
    }
    for (const sheetId of result?.layoutChanged ?? []) affected.add(String(sheetId));
    if (result?.sheetsChanged) {
      sheetsChanged = true;
      refreshSheets(session, parts);
    }
    if (handler.recalcAfter) recalc = true;
  }
  if (touched.has(STYLES_PATH)) appendNewStyles(session, parts);
  return { affected, sheetsChanged, recalc };
}

/**
 * 结构类批次。env = { ensureSources, drafts: { peek, ensure, attach, detach } }（xlsx-session-edit 注入）。
 * 调用方已校验 baseRev。
 */
export async function editStructural(session, env, ops) {
  const before = takeSnapshot(session, env.drafts.peek(session));
  let outcome;
  try {
    if (ops.some(isRestore)) {
      const target = restoreTarget(session, ops);
      const affected = applySnapshot(session, target, env.drafts);
      outcome = { affected, sheetsChanged: sheetListKey(before.sheets) !== sheetListKey(session.sheets), recalc: false };
    } else {
      outcome = await runOps(session, env, ops);
    }
  } catch (error) {
    applySnapshot(session, before, env.drafts);
    throw error;
  }
  if (outcome.recalc) {
    await env.ensureSources(session);
    markAllFormulasStale(session, env.drafts.ensure(session));
  }
  session.rev += 1;
  const snapshot = keepSnapshot(session, before);
  return {
    rev: session.rev,
    inverse: [{ kind: XLSX_SESSION_RESTORE, snapshot }],
    patches: [],
    invalidBlocks: [],
    layoutChanged: [...outcome.affected].filter((id) => session.sheets.some((sheet) => sheet.sheetId === id)),
    sheetsChanged: outcome.sheetsChanged,
    partial: false,
    newStyles: takeNewStyles(session),
  };
}
