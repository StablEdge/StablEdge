/**
 * XLSX 图表解析：worksheet rels → drawing → chart XML。序列的 cat/val 都是区间
 * 引用（生成器通常不写 numCache），用 inspect 阶段算好的全簿值表解析。
 * 条件格式解析见 xlsx-conditional-format.mjs。
 */
import { attr, columnIndex, columnLabel, decodeXmlOnce as decodeXml } from "./xlsx-xml.mjs";

// 条件格式原先与图表同模块，保留原导出路径，xlsx.mjs 与既有测试的 import 不变。
export { conditionalFormats, readDxfs } from "./xlsx-conditional-format.mjs";

const EMU_PER_PX = 9525;

/**
 * 解析 `'仪表板'!$A$17:$A$22` / `仪表板!B16` 引用，从全簿值表取值列表。
 * valuesByName: Map<sheetName, Map<ref, string>>。
 */
function resolveRangeValues(refText, valuesByName) {
  const text = decodeXml(String(refText).trim()).replaceAll("$", "");
  const bang = text.lastIndexOf("!");
  if (bang < 0) return [];
  const sheetName = text.slice(0, bang).replace(/^'|'$/g, "");
  const values = valuesByName.get(sheetName);
  if (!values) return [];
  const range = text.slice(bang + 1).toUpperCase();
  const [startRaw, endRaw] = range.split(":");
  const parse = (ref) => {
    const match = ref?.match(/^([A-Z]+)(\d+)$/);
    return match ? { col: columnIndex(match[1]), row: Number(match[2]) } : null;
  };
  const start = parse(startRaw);
  const end = parse(endRaw ?? startRaw);
  if (!start || !end) return [];
  const list = [];
  for (let row = Math.min(start.row, end.row); row <= Math.max(start.row, end.row); row += 1) {
    for (let col = Math.min(start.col, end.col); col <= Math.max(start.col, end.col); col += 1) {
      list.push(values.get(`${columnLabel(col)}${row}`) ?? "");
    }
  }
  return list;
}

/** 缓存点（numCache/strCache 的 <c:pt>）作为区间解析失败时的回退。 */
function cachedPoints(sectionXml) {
  return [...sectionXml.matchAll(/<c?:?pt\b[^>]*>[\s\S]*?<\/c?:?pt>/g)]
    .map((pt) => decodeXml(pt[0].match(/<c?:?v>([\s\S]*?)<\/c?:?v>/)?.[1] ?? ""));
}

function sectionValues(serXml, tag, valuesByName) {
  const section = serXml.match(new RegExp(`<c?:?${tag}>[\\s\\S]*?</c?:?${tag}>`))?.[0] ?? "";
  if (!section) return [];
  const ref = section.match(/<c?:?f>([\s\S]*?)<\/c?:?f>/)?.[1];
  if (ref) {
    const resolved = resolveRangeValues(ref, valuesByName);
    if (resolved.length > 0) return resolved;
  }
  return cachedPoints(section);
}

function seriesName(serXml, valuesByName) {
  const tx = serXml.match(/<c?:?tx>[\s\S]*?<\/c?:?tx>/)?.[0] ?? "";
  const cached = cachedPoints(tx);
  if (cached.length > 0 && cached[0]) return cached[0];
  const ref = tx.match(/<c?:?f>([\s\S]*?)<\/c?:?f>/)?.[1];
  if (ref) {
    const resolved = resolveRangeValues(ref, valuesByName);
    if (resolved.length > 0 && resolved[0]) return resolved[0];
  }
  return "";
}

function firstSolidFill(xml) {
  const fill = xml.match(/<a:solidFill\b[^>]*>[\s\S]*?<\/a:solidFill>/)?.[0] ?? "";
  const hex = attr(fill.match(/<a:srgbClr\b[^>]*\/?>/)?.[0] ?? "", "val");
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex}` : null;
}

function parseSeries(serXml, valuesByName) {
  // spPr 在 dPt 之外的第一个 solidFill 是系列色；dPt 内是各数据点色（饼图）。
  const withoutPoints = serXml.replace(/<c?:?dPt>[\s\S]*?<\/c?:?dPt>/g, "");
  const pointColors = [...serXml.matchAll(/<c?:?dPt>[\s\S]*?<\/c?:?dPt>/g)]
    .map((dpt) => firstSolidFill(dpt[0]))
    .filter(Boolean);
  return {
    name: seriesName(serXml, valuesByName),
    color: firstSolidFill(withoutPoints),
    categories: sectionValues(serXml, "cat", valuesByName),
    values: sectionValues(serXml, "val", valuesByName).map((v) => Number(v) || 0),
    pointColors,
  };
}

function chartKind(chartXml) {
  if (/<c?:?pieChart\b/.test(chartXml) || /<c?:?doughnutChart\b/.test(chartXml)) return "pie";
  if (/<c?:?barChart\b/.test(chartXml)) {
    const dir = attr(chartXml.match(/<c?:?barDir\b[^>]*\/?>/)?.[0] ?? "", "val");
    return dir === "bar" ? "bar_h" : "bar";
  }
  if (/<c?:?lineChart\b/.test(chartXml) || /<c?:?areaChart\b/.test(chartXml)) return "line";
  if (/<c?:?scatterChart\b/.test(chartXml)) return "line";
  return null;
}

export function chartTitle(chartXml) {
  const title = chartXml.match(/<c?:?title>[\s\S]*?<\/c?:?title>/)?.[0] ?? "";
  const text = title.match(/<a:t>([\s\S]*?)<\/a:t>/)?.[1];
  return text ? decodeXml(text) : null;
}

/** 会话读对象（xlsx-session-objects.mjs）也用：传空值表时只用图表里的缓存点。 */
export function parseChart(chartXml, valuesByName) {
  const kind = chartKind(chartXml);
  if (!kind) return null;
  const plotArea = chartXml.match(/<c?:?plotArea>[\s\S]*?<\/c?:?plotArea>/)?.[0] ?? chartXml;
  const series = [...plotArea.matchAll(/<c?:?ser>[\s\S]*?<\/c?:?ser>/g)]
    .map((ser) => parseSeries(ser[0], valuesByName))
    .filter((ser) => ser.values.length > 0);
  if (series.length === 0) return null;
  return {
    kind,
    title: chartTitle(chartXml),
    categories: series[0].categories,
    series: series.map(({ name, color, values, pointColors }) => ({ name, color, values, pointColors })),
  };
}

function anchorNumber(xml, tag) {
  return Number(xml.match(new RegExp(`<(?:xdr:)?${tag}>([\\s\\S]*?)</(?:xdr:)?${tag}>`))?.[1] ?? 0) || 0;
}

function parseAnchorFrom(anchorXml, section) {
  const block = anchorXml.match(new RegExp(`<(?:xdr:)?${section}>[\\s\\S]*?</(?:xdr:)?${section}>`))?.[0] ?? "";
  if (!block) return null;
  return {
    col: anchorNumber(block, "col"),
    colOffPx: Math.round(anchorNumber(block, "colOff") / EMU_PER_PX),
    row: anchorNumber(block, "row"),
    rowOffPx: Math.round(anchorNumber(block, "rowOff") / EMU_PER_PX),
  };
}

function parseAnchor(anchorXml) {
  const from = parseAnchorFrom(anchorXml, "from");
  if (!from) return null;
  const to = parseAnchorFrom(anchorXml, "to");
  const ext = anchorXml.match(/<(?:xdr:)?ext\b[^>]*\/?>/)?.[0] ?? "";
  const cx = Number(attr(ext, "cx")) || 0;
  const cy = Number(attr(ext, "cy")) || 0;
  return {
    col: from.col,
    colOffPx: from.colOffPx,
    row: from.row,
    rowOffPx: from.rowOffPx,
    widthPx: cx > 0 ? Math.round(cx / EMU_PER_PX) : null,
    heightPx: cy > 0 ? Math.round(cy / EMU_PER_PX) : null,
    toCol: to?.col ?? null,
    toColOffPx: to?.colOffPx ?? null,
    toRow: to?.row ?? null,
    toRowOffPx: to?.rowOffPx ?? null,
  };
}

function normalizeTarget(target, baseDir) {
  const raw = String(target || "");
  if (raw.startsWith("/")) return raw.slice(1);
  if (raw.startsWith("../")) return `xl/${raw.slice(3)}`;
  return `${baseDir}/${raw}`;
}

async function relsMap(zip, ownerPath) {
  const dir = ownerPath.slice(0, ownerPath.lastIndexOf("/"));
  const relsPath = `${dir}/_rels/${ownerPath.slice(ownerPath.lastIndexOf("/") + 1)}.rels`;
  const xml = (await zip.file(relsPath)?.async("string")) ?? "";
  const rels = new Map();
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    rels.set(attr(match[0], "Id"), normalizeTarget(attr(match[0], "Target"), dir));
  }
  return rels;
}

/** 读取某工作表的全部图表（含锚点与解析后的序列数据）。 */
export async function readSheetCharts(zip, sheetPath, valuesByName) {
  const sheetRels = await relsMap(zip, sheetPath);
  const sheetXml = (await zip.file(sheetPath)?.async("string")) ?? "";
  const drawingRelId = attr(sheetXml.match(/<drawing\b[^>]*\/?>/)?.[0] ?? "", "r:id");
  const drawingPath = sheetRels.get(drawingRelId);
  if (!drawingPath) return [];
  const drawingXml = await zip.file(drawingPath)?.async("string");
  if (!drawingXml) return [];
  const drawingRels = await relsMap(zip, drawingPath);
  const charts = [];
  for (const anchorMatch of drawingXml.matchAll(
    /<(?:xdr:)?(oneCellAnchor|twoCellAnchor|absoluteAnchor)\b[\s\S]*?<\/(?:xdr:)?\1>/g,
  )) {
    const anchorXml = anchorMatch[0];
    const anchor = parseAnchor(anchorXml);
    if (!anchor) continue;
    const chartRelId = attr(anchorXml.match(/<c:chart\b[^>]*\/?>/)?.[0] ?? "", "r:id");
    const chartPath = drawingRels.get(chartRelId);
    if (!chartPath) continue;
    const chartXml = await zip.file(chartPath)?.async("string");
    if (!chartXml) continue;
    const chart = parseChart(chartXml, valuesByName);
    if (chart) charts.push({ ...chart, anchor });
  }
  return charts;
}
