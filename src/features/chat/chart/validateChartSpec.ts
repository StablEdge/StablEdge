/**
 * StablEdge Chart DSL 的严格校验（正向白名单，不引第三方 schema 库）。
 *
 * 入参是 `unknown`（JSON.parse 的结果或任意对象），出参要么是规范化后的 `ChartSpec`，
 * 要么是 `{ ok: false, code, reason }`。规范化：`columns` 统一成对象、`rows` 统一成与
 * columns 对齐的二维数组、`y` 统一成数组、列类型缺省时按数据推断。
 */
import type { ChartCell, ChartColumn, ChartSpec, ChartType, ChartValidation } from "./chartSpec";
import {
  ChartSpecError,
  fail,
  isPlainObject,
  optionalText,
  rejectFunction,
  rejectUnknownKeys,
  requireObject,
  requireText,
  checkText,
} from "./chartGuards";
import {
  CHART_COLUMN_KEYS,
  CHART_COLUMN_TYPES,
  CHART_ERROR,
  CHART_MAX_COLUMNS,
  CHART_MAX_POINTS,
  CHART_MAX_ROWS,
  CHART_MAX_SERIES,
  CHART_SPEC_KEYS,
  CHART_SPEC_VERSION,
  CHART_TEXT_MAX_CHARS,
  CHART_TITLE_MAX_CHARS,
  CHART_TYPES,
} from "./constants";

function requireArray(value: unknown, path: string, max: number, what: string): unknown[] {
  rejectFunction(value, path);
  if (!Array.isArray(value)) fail(CHART_ERROR.INVALID_FIELD, `${path}: expected array`);
  if (value.length === 0) fail(CHART_ERROR.INVALID_FIELD, `${path}: empty`);
  if (value.length > max) fail(CHART_ERROR.TOO_LARGE, `${path}: more than ${max} ${what}`);
  return value;
}

function parseCell(value: unknown, path: string): ChartCell {
  rejectFunction(value, path);
  if (value === null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(CHART_ERROR.INVALID_FIELD, `${path}: number not finite`);
    return value;
  }
  if (typeof value === "string") return checkText(value, path, CHART_TEXT_MAX_CHARS);
  return fail(CHART_ERROR.INVALID_FIELD, `${path}: cell must be number, string or null`);
}

/** 列声明可以是字符串（只给 key），也可以是 `{key, label?, type?, unit?}`。 */
function parseColumn(value: unknown, path: string): Omit<ChartColumn, "type"> & { type?: string } {
  if (typeof value === "string") {
    const key = requireText(value, path, CHART_TEXT_MAX_CHARS);
    return { key, label: key };
  }
  const raw = requireObject(value, path);
  rejectUnknownKeys(raw, CHART_COLUMN_KEYS, path);
  const key = requireText(raw.key, `${path}.key`, CHART_TEXT_MAX_CHARS);
  const label = optionalText(raw.label, `${path}.label`, CHART_TEXT_MAX_CHARS) ?? key;
  const unit = optionalText(raw.unit, `${path}.unit`, CHART_TEXT_MAX_CHARS);
  let type: string | undefined;
  if (raw.type !== undefined) {
    type = requireText(raw.type, `${path}.type`, CHART_TEXT_MAX_CHARS);
    if (!(CHART_COLUMN_TYPES as readonly string[]).includes(type)) {
      fail(CHART_ERROR.INVALID_FIELD, `${path}.type: unsupported "${type}"`);
    }
  }
  return { key, label, type, ...(unit ? { unit } : {}) };
}

/** 行可以是与 columns 对齐的数组，也可以是以列 key 为键的对象。 */
function parseRow(value: unknown, keys: readonly string[], path: string): ChartCell[] {
  if (Array.isArray(value)) {
    if (value.length !== keys.length) {
      fail(CHART_ERROR.INVALID_FIELD, `${path}: expected ${keys.length} cells`);
    }
    return value.map((cell, index) => parseCell(cell, `${path}[${index}]`));
  }
  if (!isPlainObject(value)) fail(CHART_ERROR.INVALID_FIELD, `${path}: expected array or object`);
  rejectUnknownKeys(value, keys, path);
  return keys.map((key) => parseCell(value[key] ?? null, `${path}.${key}`));
}

function inferType(rows: ChartCell[][], index: number): ChartColumn["type"] {
  const numeric = rows.every((row) => row[index] === null || typeof row[index] === "number");
  return numeric ? "number" : "string";
}

function checkColumnType(column: ChartColumn, rows: ChartCell[][], index: number): void {
  if (column.type !== "number") return;
  if (rows.some((row) => row[index] !== null && typeof row[index] !== "number")) {
    fail(CHART_ERROR.INVALID_FIELD, `column "${column.key}": non-number cell`);
  }
}

function parseColumnsAndRows(raw: Record<string, unknown>): {
  columns: ChartColumn[];
  rows: ChartCell[][];
} {
  const declared = requireArray(raw.columns, "columns", CHART_MAX_COLUMNS, "columns").map(
    (column, index) => parseColumn(column, `columns[${index}]`),
  );
  const keys = declared.map((column) => column.key);
  if (new Set(keys).size !== keys.length) fail(CHART_ERROR.INVALID_FIELD, "columns: duplicate key");
  const rows = requireArray(raw.rows, "rows", CHART_MAX_ROWS, "rows").map((row, index) =>
    parseRow(row, keys, `rows[${index}]`),
  );
  const columns = declared.map((column, index) => {
    const type = (column.type as ChartColumn["type"] | undefined) ?? inferType(rows, index);
    const parsed: ChartColumn = { ...column, type };
    checkColumnType(parsed, rows, index);
    return parsed;
  });
  return { columns, rows };
}

function keyList(value: unknown, path: string): string[] {
  const list = Array.isArray(value) ? value : [value];
  return requireArray(list, path, CHART_MAX_SERIES, "series").map((item, index) =>
    requireText(item, `${path}[${index}]`, CHART_TEXT_MAX_CHARS),
  );
}

function columnOf(columns: ChartColumn[], key: string, path: string): ChartColumn {
  const column = columns.find((item) => item.key === key);
  if (!column) fail(CHART_ERROR.INVALID_FIELD, `${path}: no column "${key}"`);
  return column;
}

function requireNumeric(columns: ChartColumn[], key: string, path: string): void {
  if (columnOf(columns, key, path).type !== "number") {
    fail(CHART_ERROR.INVALID_FIELD, `${path}: column "${key}" must be number`);
  }
}

/** 系列数：长表按 series 列去重计数，宽表就是 y 列数。 */
function seriesCount(spec: ChartSpec): number {
  if (!spec.series) return spec.y.length;
  const index = spec.columns.findIndex((column) => column.key === spec.series);
  return new Set(spec.rows.map((row) => String(row[index]))).size;
}

/** 各图类型对 x / y / series / value / stack 的约束。 */
function checkEncoding(spec: ChartSpec): void {
  const { columns, type } = spec;
  columnOf(columns, spec.x, "x");
  if (spec.series) columnOf(columns, spec.series, "series");
  const single = type === "pie" || type === "heatmap" || Boolean(spec.series);
  if (single && spec.y.length !== 1) fail(CHART_ERROR.INVALID_FIELD, "y: expected one column");
  if (spec.stack && type !== "bar" && type !== "line") {
    fail(CHART_ERROR.INVALID_FIELD, `stack: not supported for ${type}`);
  }
  if ((type === "pie" || type === "heatmap") && spec.series) {
    fail(CHART_ERROR.INVALID_FIELD, `series: not supported for ${type}`);
  }
  if (type === "heatmap") {
    if (!spec.value) fail(CHART_ERROR.INVALID_FIELD, "value: required for heatmap");
    columnOf(columns, spec.y[0], "y");
    requireNumeric(columns, spec.value, "value");
  } else {
    if (spec.value) fail(CHART_ERROR.INVALID_FIELD, "value: only for heatmap");
    spec.y.forEach((key, index) => requireNumeric(columns, key, `y[${index}]`));
  }
  if (type === "scatter") requireNumeric(columns, spec.x, "x");
  const count = seriesCount(spec);
  if (count > CHART_MAX_SERIES)
    fail(CHART_ERROR.TOO_LARGE, `series: more than ${CHART_MAX_SERIES}`);
  const points = spec.rows.length * (spec.series ? 1 : spec.y.length);
  if (points > CHART_MAX_POINTS) {
    fail(CHART_ERROR.TOO_LARGE, `points: ${points} exceeds ${CHART_MAX_POINTS}`);
  }
}

function buildSpec(input: unknown): ChartSpec {
  const raw = requireObject(input, "spec");
  rejectUnknownKeys(raw, CHART_SPEC_KEYS, "spec");
  if (raw.v !== CHART_SPEC_VERSION) fail(CHART_ERROR.VERSION, `v: expected ${CHART_SPEC_VERSION}`);
  const type = requireText(raw.type, "type", CHART_TEXT_MAX_CHARS);
  if (!(CHART_TYPES as readonly string[]).includes(type)) {
    fail(CHART_ERROR.INVALID_FIELD, `type: unsupported "${type}"`);
  }
  rejectFunction(raw.stack, "stack");
  if (raw.stack !== undefined && typeof raw.stack !== "boolean") {
    fail(CHART_ERROR.INVALID_FIELD, "stack: expected boolean");
  }
  const { columns, rows } = parseColumnsAndRows(raw);
  const title = optionalText(raw.title, "title", CHART_TITLE_MAX_CHARS);
  const unit = optionalText(raw.unit, "unit", CHART_TEXT_MAX_CHARS);
  const series = optionalText(raw.series, "series", CHART_TEXT_MAX_CHARS);
  const value = optionalText(raw.value, "value", CHART_TEXT_MAX_CHARS);
  if (raw.y === undefined) fail(CHART_ERROR.INVALID_FIELD, "y: required");
  const spec: ChartSpec = {
    v: CHART_SPEC_VERSION,
    type: type as ChartType,
    ...(title ? { title } : {}),
    ...(unit ? { unit } : {}),
    columns,
    rows,
    x: requireText(raw.x, "x", CHART_TEXT_MAX_CHARS),
    y: keyList(raw.y, "y"),
    ...(series ? { series } : {}),
    ...(value ? { value } : {}),
    stack: raw.stack === true,
  };
  checkEncoding(spec);
  return spec;
}

export function validateChartSpec(input: unknown): ChartValidation {
  try {
    return { ok: true, spec: buildSpec(input) };
  } catch (error) {
    if (error instanceof ChartSpecError)
      return { ok: false, code: error.code, reason: error.message };
    throw error;
  }
}
