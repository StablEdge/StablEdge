/**
 * 工作表浮动对象（设计附录 A.5）：从 drawing / chart 部件读出 XlsxSheetObject[]，随 layout 返回。
 * 对象 id = `${drawing 部件路径}#${cNvPr id}`，跨保存稳定；锚点保留 EMU 原值，不换算。
 * 批 4 的对象编辑 op 直接改 drawing XML，经 replacePart 作废这里的缓存（session.derived.objects）。
 *
 * 解析在 xlsx-drawing-objects.mjs（批 4 补，11-20 维护者定）。本文件只做会话这一头：
 * - 表 → 表 rels 里的 drawing（只看 rels，不读可能很大的表 XML）→ drawing rels 解析图片、图表路径；
 * - 图表数据先只用图表部件里的缓存点（Excel 存的文件都带）；没缓存的给占位，写明类型和标题；
 * - 主题色给形状的 schemeClr / 样式引用用；
 * - 任何解析错误都退回空列表：宁可这张表不显示对象，也不能让 layout 失败、整张表打不开。
 */

import { chartTitle, parseChart } from "./xlsx-chart.mjs";
import { parseDrawingObjects } from "./xlsx-drawing-objects.mjs";
import { readThemeColors } from "./xlsx-drawing-shape.mjs";
import { relsPathOf, resolveTarget } from "./xlsx-op-structure-parts.mjs";
import { readPart } from "./xlsx-session-core.mjs";
import { WORKBOOK_PATH, attr, decodeXml } from "./xlsx-xml.mjs";

const REL_TYPE_SUFFIX = Object.freeze({ DRAWING: "/drawing", THEME: "/theme" });
const EXTERNAL_MODE = "External";
/** 图表数据不按区间重算，只读缓存点（见 xlsx-chart.mjs 的回退）。 */
const NO_SHEET_VALUES = new Map();
const UNKNOWN_CHART_KIND = "unknown";

function textPart(session, name) {
  const data = readPart(session, name);
  return data === null ? null : data.toString("utf8");
}

/** 部件的 rels：Map<Id, { type, external, path }>（外链的 path 是原 Target）。 */
function relsOf(session, ownerPath) {
  const rels = new Map();
  const xml = textPart(session, relsPathOf(ownerPath)) ?? "";
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const external = attr(m[0], "TargetMode") === EXTERNAL_MODE;
    const target = decodeXml(attr(m[0], "Target"));
    rels.set(attr(m[0], "Id"), {
      type: attr(m[0], "Type"),
      external,
      path: external ? target : resolveTarget(ownerPath, target),
    });
  }
  return rels;
}

function chartOf(session, chartPath) {
  const xml = textPart(session, chartPath);
  if (!xml) return null;
  const data = parseChart(xml, NO_SHEET_VALUES);
  if (data) return data;
  const kind = xml.match(/<(?:\w+:)?plotArea\b[\s\S]*?<(?:\w+:)?(\w+Chart)\b/)?.[1] ?? UNKNOWN_CHART_KIND;
  return { unsupportedKind: kind, title: chartTitle(xml) };
}

function themeOf(session) {
  const rel = [...relsOf(session, WORKBOOK_PATH).values()].find(
    (r) => !r.external && r.type.endsWith(REL_TYPE_SUFFIX.THEME),
  );
  return readThemeColors(rel ? textPart(session, rel.path) : null);
}

function parseSheetObjects(session, sheetId) {
  const sheet = session.sheets.find((item) => String(item.sheetId) === String(sheetId));
  if (!sheet?.path) return [];
  const drawings = [...relsOf(session, sheet.path).values()].filter(
    (r) => !r.external && r.type.endsWith(REL_TYPE_SUFFIX.DRAWING),
  );
  if (drawings.length === 0) return [];
  const theme = themeOf(session);
  const objects = [];
  for (const { path: drawingPath } of drawings) {
    const xml = textPart(session, drawingPath);
    if (!xml) continue;
    const rels = relsOf(session, drawingPath);
    const env = {
      drawingPath,
      theme,
      rel: (relId) => rels.get(relId) ?? null,
      chartOf: (chartPath) => chartOf(session, chartPath),
    };
    for (const object of parseDrawingObjects(xml, env)) objects.push({ ...object, z: objects.length });
  }
  return objects;
}

/** @returns {object[]} XlsxSheetObject[] */
export function readSheetObjects(session, sheetId) {
  const cached = session.derived.objects.get(sheetId);
  if (cached) return cached;
  let objects;
  try {
    objects = parseSheetObjects(session, sheetId);
  } catch {
    objects = [];
  }
  session.derived.objects.set(sheetId, objects);
  return objects;
}
