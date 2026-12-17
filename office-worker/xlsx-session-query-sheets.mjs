/**
 * query kind "sheets"（设计附录 A.1b，批 1）：当前表清单。编辑回包 sheetsChanged 为 true 时前端用它刷新标签。
 * query = {}，结果 { sheets: XlsxSheetMeta[] }。不读任何表数据。
 */

import { registerQueryKind } from "./xlsx-session-query.mjs";

function sheets(session) {
  return {
    sheets: session.sheets.map(({ sheetId, name, visibility }) => ({ sheetId, name, visibility })),
  };
}

registerQueryKind("sheets", sheets);
