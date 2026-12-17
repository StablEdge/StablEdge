/**
 * 把草稿覆盖层接到批 1 的会话上（附录 A.1b）。worker.mjs 启动时 import 本文件。
 *
 * - overlayCell / overlayRows：读块和取值时先问草稿；没编辑过的会话不建草稿，直接返回空。
 * - overlayExtent：草稿格的范围，sheetData 的 maxRow / maxCol 取它和文件范围的较大值（A.8 11-19 15:0x）。
 * - onClose：会话关闭时丢掉草稿、停后台补算。onRebase：保存后原地换底稿，草稿清空。
 *   两者都丢掉结构类 op 的撤销快照（对不上新底稿）；换底稿还丢条件格式缓存。
 * - 同时导出 `xlsx.session.edit` 的处理函数，worker.mjs 的方法表加一行指向它。
 * - 给按路径保存注入 zip 读端和临时会话（openSessionForPath）。
 * - 草稿同步读表：edit 入口和按路径保存的临时会话都先 await ensureSheetSources 备好全簿各表
 *   （依赖索引第一次编辑就扫全簿公式，跨表引用也要算，所以不能只备 op 涉及的表）。
 *
 * 依赖批 1 的 zip-read.mjs（openZip）、xlsx-session.mjs（getSession / sheetData / openSessionForPath / closeSession）、xlsx-session-hooks.mjs（挂点）、
 * xlsx-session-blocks.mjs（encodeCell）、xlsx-session-constants.mjs（块大小）；
 * 名字以附录 A 为准。批 1 合入前 worker.mjs 不 import 本文件。
 */

import { createSessionAdapter, overlayCellOf, overlayExtentOf, overlayRowsOf } from "./xlsx-draft-adapter.mjs";
import { providePathSaveDeps } from "./xlsx-save-path.mjs";
import { closeSession, ensureSheetSources, getSession, openSessionForPath, readPart, sheetData } from "./xlsx-session.mjs";
import { openZip } from "./zip-read.mjs";
import { encodeCell } from "./xlsx-session-blocks.mjs";
import { BLOCK_COLS, BLOCK_ROWS } from "./xlsx-session-constants.mjs";
import { registerSessionHooks } from "./xlsx-session-hooks.mjs";
import { createSessionEditHandler, dropDraft, peekDraft } from "./xlsx-session-edit.mjs";
import { dropCfCache } from "./xlsx-session-cf.mjs";
import { dropSnapshots } from "./xlsx-session-structure.mjs";
import { WORKBOOK_PATH } from "./xlsx-xml.mjs";
import { isDate1904Workbook } from "./xlsx-save-read-cell.mjs";

/** 处理器 readCell 用批 1 的 encodeCell（日期格 t = "d"）；date1904 每次现读 workbook.xml（会话里可能被改）。 */
const createAdapter = (session) =>
  createSessionAdapter(session, sheetData, {
    encode: (sheetId, base) => encodeCell(session, sheetId, base),
    date1904: () => isDate1904Workbook(readPart(session, WORKBOOK_PATH)?.toString("utf8") ?? ""),
  });
const ensureSources = (session) =>
  ensureSheetSources(
    session,
    session.sheets.map((sheet) => sheet.sheetId),
  );
const createView = (session) => ({
  blockRows: BLOCK_ROWS,
  blockCols: BLOCK_COLS,
  encode: (sheetId, base) => encodeCell(session, sheetId, base),
});

registerSessionHooks({
  overlayCell(session, sheetId, r, c) {
    return overlayCellOf(peekDraft(session), sheetId, r, c);
  },
  overlayRows(session, sheetId, r0, r1, c0, c1) {
    return overlayRowsOf(peekDraft(session), sheetId, r0, r1, c0, c1);
  },
  overlayExtent(session, sheetId) {
    return overlayExtentOf(peekDraft(session), sheetId);
  },
  onClose(session) {
    dropDraft(session);
    dropSnapshots(session);
  },
  onRebase(session) {
    dropCfCache(session);
    dropDraft(session);
    dropSnapshots(session);
  },
});

export const handleXlsxSessionEdit = createSessionEditHandler({ getSession, ensureSources, createAdapter, createView });

/** 按路径保存的临时会话只读原文件，算完缓存值就关。tmpDir 由宿主随请求给（见附录 A.1b）。 */
providePathSaveDeps({
  openZip,
  async openAdapter(path, { tmpDir } = {}) {
    const session = await openSessionForPath(path, { tmpDir });
    try {
      await ensureSources(session);
    } catch (error) {
      closeSession(session);
      throw error;
    }
    return { adapter: createAdapter(session), close: () => closeSession(session) };
  },
});
