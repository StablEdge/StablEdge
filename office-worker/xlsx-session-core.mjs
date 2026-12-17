/**
 * 会话表和部件读写（设计附录 A.1b 的 getSession / closeSession / takeNewStyles / readPart / replacePart）。
 * 对外一律经 xlsx-session.mjs 再导出；本文件单独放，是为了让 sheet / source / blocks 引用它时不成环。
 *
 * Session = { id, path, fileHash, zip, sheets: [{ sheetId, name, path, index }], rev, tmpDir }
 * sheets 条目另带 visibility；另有批 1 私有字段：styles（XlsxCellStyle[]）、sentStyleCount、
 * meta（byteSize / modifiedMs / dxfs / defaultFont）、parts（覆盖表）、derived（派生缓存）、closed、registered。
 * derived.sources 是表 XML source 的缓存槽（sheetId → { source } 或 { loading }），由 xlsx-session-source.mjs
 * 的 ensureSheetSource 填；作废时一律经本文件的 dropSheetSource / dropAllSheetSources，顺带 source.close?.()。
 */

import { randomUUID } from "node:crypto";

import { SESSION_ID_PREFIX } from "./xlsx-session-constants.mjs";
import { sessionHooks } from "./xlsx-session-hooks.mjs";
import { readSheetList } from "./xlsx-session-sheet-list.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

/** 前端会话（经 xlsx.session.open 开的）；openSessionForPath 的临时会话不进这里。 */
const sessions = new Map();

/** 部件名 → 要作废的派生缓存（replacePart 用）。 */
const PART_INVALIDATION = Object.freeze([
  { test: (name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name), drop: (s, name) => dropSheetCaches(s, name) },
  { test: (name) => name === "xl/workbook.xml" || name.endsWith(".rels"), drop: (s) => (s.derived.sheetsStale = true) },
  { test: (name) => name === "xl/styles.xml", drop: (s) => (s.derived.styles = null) },
  { test: (name) => name === "xl/sharedStrings.xml", drop: (s) => (s.derived.sharedStrings = null) },
  { test: (name) => /^xl\/(drawings|charts)\//.test(name), drop: (s) => s.derived.objects.clear() },
]);

/**
 * 当前表清单。改过 workbook / 关系部件后（sheetsStale）按覆盖表重读一次；读不出 workbook 时保留上一份。
 * 一个 op 里先后改 workbook 和 rels 时，中途读到的半成品会被后一次改动再次标旧，op 结束后读到的总是最终状态。
 */
function currentSheets(session) {
  const derived = session.derived;
  if (derived.sheetsStale) {
    derived.sheetsStale = false;
    derived.sheets = readSheetList((name) => readPart(session, name)?.toString("utf8") ?? "") ?? derived.sheets;
  }
  return derived.sheets;
}

/**
 * 新建会话对象（不登记）。zip、sheets、styles 由打开流程填。
 * `sheets` 是存取器：读时按需重读（currentSheets），赋值（原地换底稿的 Object.assign）直接换成新清单。
 */
export function createSessionRecord({ path, fileHash, zip, sheets, styles, meta, tmpDir }) {
  return {
    id: `${SESSION_ID_PREFIX}${randomUUID()}`,
    path,
    fileHash,
    zip,
    get sheets() {
      return currentSheets(this);
    },
    set sheets(next) {
      this.derived.sheets = next;
      this.derived.sheetsStale = false;
    },
    rev: 0,
    tmpDir,
    styles,
    sentStyleCount: styles.length,
    meta,
    parts: new Map(),
    derived: {
      sheets,
      sheetsStale: false,
      styles: null,
      sharedStrings: null,
      sources: new Map(),
      rowIndex: new Map(),
      blocks: new Map(),
      objects: new Map(),
    },
    closed: false,
    registered: false,
  };
}

/** 登记到会话表（只给 xlsx.session.open 用）。 */
export function registerSession(session) {
  session.registered = true;
  sessions.set(session.id, session);
}

/** 会话表里的会话；不存在（超时被关、worker 重启）抛 OFFICE_XLSX_SESSION_GONE。 */
export function getSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) throw new OfficeWorkerError(OFFICE_WORKER_ERROR.XLSX_SESSION_GONE, `xlsx session ${sessionId} is gone`);
  return session;
}

/** 关 zip、触发 onClose、丢缓存；登记过的摘掉。重复调用无害。 */
export function closeSession(session) {
  if (!session || session.closed) return;
  session.closed = true;
  if (session.registered) sessions.delete(session.id);
  try {
    sessionHooks.onClose(session);
  } finally {
    dropAllSheetSources(session);
    session.zip?.close();
    session.parts.clear();
    session.derived.rowIndex.clear();
    session.derived.blocks.clear();
    session.derived.objects.clear();
  }
}

/** 已发给前端之后新增的样式；调用后计数前移。open / 原地换底稿时由打开流程把计数重置为整表长度。 */
export function takeNewStyles(session) {
  const from = session.sentStyleCount;
  if (session.styles.length <= from) return null;
  session.sentStyleCount = session.styles.length;
  return { from, items: session.styles.slice(from) };
}

/** 先查覆盖表（null = 已删除），没有再读 zip；zip 里也没有返回 null。 */
export function readPart(session, name) {
  if (session.parts.has(name)) return session.parts.get(name);
  return session.zip?.entries.has(name) ? session.zip.read(name) : null;
}

/** data 为 null 表示删除。按部件类型作废派生缓存。 */
export function replacePart(session, name, data) {
  const value = data === null ? null : Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
  session.parts.set(name, value);
  for (const rule of PART_INVALIDATION) if (rule.test(name)) rule.drop(session, name);
}

/** 表 XML source 的缓存槽；只给 xlsx-session-source.mjs 用。 */
export function sheetSourceSlots(session) {
  return session.derived.sources;
}

/** 作废一张表的 source（加载中的那份由 ensureSheetSource 发现后自己关）。 */
export function dropSheetSource(session, sheetId) {
  const slot = session.derived.sources.get(sheetId);
  session.derived.sources.delete(sheetId);
  slot?.source?.close?.();
}

/** 作废全部 source：closeSession 和原地换底稿（rebase，onRebase 之前）调用。 */
export function dropAllSheetSources(session) {
  for (const sheetId of [...session.derived.sources.keys()]) dropSheetSource(session, sheetId);
}

/** 覆盖表里的全部部件（批 2 保存时用）：Map<name, Buffer | null>。 */
export function partOverrides(session) {
  return session.parts;
}

function dropSheetCaches(session, partName) {
  const sheet = session.sheets.find((item) => item.path === partName);
  if (!sheet) return;
  dropSheetSource(session, sheet.sheetId);
  session.derived.rowIndex.delete(sheet.sheetId);
  for (const key of session.derived.blocks.keys()) if (key.startsWith(`${sheet.sheetId}:`)) session.derived.blocks.delete(key);
}
