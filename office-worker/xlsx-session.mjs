/**
 * Excel Canvas 会话（设计附录 A.1 / A.1b，归批 1）：worker 方法 `xlsx.session.*` 的入口和对各批的公共导出。
 * 各批只从本文件 import 会话函数（getSession / openSessionForPath / closeSession / takeNewStyles /
 * readPart / replacePart / sheetData / readRange / sheetLayout / ensureSheetSource / ensureSheetSources），
 * 不直接引用 xlsx-session-core.mjs 等内部文件。
 * edit 归批 2（xlsx-session-edit*.mjs，在 worker.mjs 里单独加一行分发）。
 *
 * 大表要落盘（A.8「11-19 15:4x」），取表 XML 可能要等磁盘：每个方法入口先 await ensureSheetSource，
 * 之后的 sheetData / readRange / query kind / op 都是同步的，用 sheetSource 取已就绪的 source。
 */

import { closeSession, getSession, registerSession } from "./xlsx-session-core.mjs";
import { BLOCK_COLS, BLOCK_ROWS, MAX_BLOCKS_PER_READ } from "./xlsx-session-constants.mjs";
import { readBlocks } from "./xlsx-session-blocks.mjs";
import { readSheetObjects } from "./xlsx-session-objects.mjs";
import { openSessionForPath, rebaseSession } from "./xlsx-session-open.mjs";
import { runQuery } from "./xlsx-session-query.mjs";
import { sheetLayout } from "./xlsx-session-sheet.mjs";
import { ensureSheetSource, ensureSheetSources } from "./xlsx-session-source.mjs";
import { readWithUncachedSources } from "./xlsx-session-uncached.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export {
  closeSession,
  getSession,
  partOverrides,
  readPart,
  replacePart,
  takeNewStyles,
} from "./xlsx-session-core.mjs";
// sheetLayout：批 4 Agent read_content（xlsx-read-summary.mjs）取已用范围、合并、冻结
export { readRange, sheetData, sheetLayout } from "./xlsx-session-sheet.mjs";
export { ensureSheetSource, ensureSheetSources } from "./xlsx-session-source.mjs";
/**
 * openSessionForPath(path, { tmpDir }) -> Promise<Session>：不经前端开一个临时会话（Agent read_content / read_range、
 * 按路径保存用）。不进会话表、不受空闲超时管；调用方必须 try { … } finally { closeSession(s) }。
 */
export { openSessionForPath } from "./xlsx-session-open.mjs";

export const METHOD_XLSX_SESSION_OPEN = "xlsx.session.open";
export const METHOD_XLSX_SESSION_LAYOUT = "xlsx.session.layout";
export const METHOD_XLSX_SESSION_READ_BLOCKS = "xlsx.session.readBlocks";
export const METHOD_XLSX_SESSION_QUERY = "xlsx.session.query";
export const METHOD_XLSX_SESSION_CLOSE = "xlsx.session.close";

/**
 * params = { path, sessionId?, tmpDir }。传了 sessionId 且仍在表里 = 原地换底稿（id、rev 不变，
 * 丢掉全部 source 和解析缓存后调 onRebase）；不在表里就按新开。
 */
async function handleOpen(params) {
  const existing = params.sessionId ? findSession(params.sessionId) : null;
  if (existing) return sessionOpenResult(await rebaseSession(existing, params.path, { tmpDir: params.tmpDir }));
  const session = await openSessionForPath(params.path, { tmpDir: params.tmpDir });
  registerSession(session);
  return sessionOpenResult(session);
}

function findSession(sessionId) {
  try {
    return getSession(sessionId);
  } catch (error) {
    if (error instanceof OfficeWorkerError && error.code === OFFICE_WORKER_ERROR.XLSX_SESSION_GONE) return null;
    throw error;
  }
}

/** XlsxSessionOpenResult；只给前端用得上的字段，zip、覆盖表、临时目录不出 worker。 */
function sessionOpenResult(session) {
  return {
    sessionId: session.id,
    fileHash: session.fileHash,
    byteSize: session.meta.byteSize,
    modifiedMs: session.meta.modifiedMs,
    rev: session.rev,
    blockRows: BLOCK_ROWS,
    blockCols: BLOCK_COLS,
    sheets: session.sheets.map(({ sheetId, name, visibility }) => ({ sheetId, name, visibility })),
    styles: session.styles,
    dxfs: session.meta.dxfs,
    defaultFont: session.meta.defaultFont,
  };
}

async function handleLayout({ sessionId, sheetId }) {
  const session = getSession(sessionId);
  await ensureSheetSource(session, sheetId);
  const layout = sheetLayout(session, sheetId);
  return { ...layout, objects: readSheetObjects(session, sheetId) };
}

async function handleReadBlocks({ sessionId, blocks }) {
  const session = getSession(sessionId);
  if (!Array.isArray(blocks) || blocks.length > MAX_BLOCKS_PER_READ) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `readBlocks takes at most ${MAX_BLOCKS_PER_READ} blocks`);
  }
  await ensureSheetSources(
    session,
    blocks.map((block) => block?.sheetId),
  );
  // 无缓存值的公式跨表引用到还没加载的表时，加载后重读一次（U-13）。
  return readWithUncachedSources(session, () => readBlocks(session, blocks));
}

async function handleQuery({ sessionId, query }) {
  const session = getSession(sessionId);
  await ensureSheetSources(session, querySheetIds(session, query));
  return readWithUncachedSources(session, () => runQuery(session, query));
}

/** query 要读的表：带 sheetId 就是那一张，sheetId 为 null（find 查全簿）就是全部，没有这个字段就不读表。 */
function querySheetIds(session, query) {
  if (!query || !Object.hasOwn(query, "sheetId")) return [];
  if (query.sheetId === null) return session.sheets.map((sheet) => sheet.sheetId);
  return [query.sheetId];
}

/** 会话已不存在也算成功。应答协议不允许空 result，回 { closed }，宿主对前端返回 null。 */
async function handleClose({ sessionId }) {
  try {
    closeSession(getSession(sessionId));
    return { closed: true };
  } catch (error) {
    if (error instanceof OfficeWorkerError && error.code === OFFICE_WORKER_ERROR.XLSX_SESSION_GONE) return { closed: false };
    throw error;
  }
}

/** worker.mjs 的分发表：方法名 → 处理函数。 */
export const XLSX_SESSION_METHODS = Object.freeze({
  [METHOD_XLSX_SESSION_OPEN]: handleOpen,
  [METHOD_XLSX_SESSION_LAYOUT]: handleLayout,
  [METHOD_XLSX_SESSION_READ_BLOCKS]: handleReadBlocks,
  [METHOD_XLSX_SESSION_QUERY]: handleQuery,
  [METHOD_XLSX_SESSION_CLOSE]: handleClose,
});
