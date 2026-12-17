/**
 * 填充柄的序列推断（纯函数，不碰 XML）：给一条源格（沿填充方向排好），算出往外延伸的每一格。
 *
 * 规则照 Excel 的「自动填充」：
 * - copy 模式：源格循环复制；公式只记偏移，由调用方平移相对引用。
 * - 单个数字：auto 复制，series 每格 +1（Excel 按住 Ctrl 拖的效果）。
 * - 多个数字：按最小二乘线性趋势延伸（等差数列就是原步长）。
 * - 日期：单格逐日；多格同一天号且月差恒定按月（含跨年、月末截到当月最后一天），
 *   否则日差恒定按日，再否则线性趋势。
 * - 内置序列（星期、月份、季度、天干地支，见 xlsx-fill-lists.mjs）：按序号步长循环，沿用源格大小写。
 * - 带数字的文本（「第1组」「Item 007」）：前后缀相同且末尾数字等差时按步长，保留前导零位数，
 *   不出现负数（往上拖到 0 以下取绝对值，照 Excel）。数字用 BigInt，长编号不丢精度。
 * - 混合类型：每个源格各自成一个序列，每循环一轮 +1（数字、日期、带数字文本、内置序列），
 *   其余类型照抄。
 */

import { FILL_LISTS } from "./xlsx-fill-lists.mjs";

export const FILL_MODE = Object.freeze({ AUTO: "auto", COPY: "copy", SERIES: "series" });

export const FILL_CELL_TYPE = Object.freeze({
  NUMBER: "number",
  DATE: "date",
  TEXT: "text",
  BOOL: "bool",
  FORMULA: "formula",
  EMPTY: "empty",
});

const SIGNIFICANT_DIGITS = 15;
const MS_PER_DAY = 86_400_000;
const UNIX_EPOCH_SERIAL_1900 = 25569;
const DATE1904_SERIAL_SHIFT = 1462;
const MONTHS_PER_YEAR = 12;
const TEXT_NUMBER_RE = /^(.*?)(\d+)(\D*)$/s;
const LEADING_ZERO = "0";

function mod(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

function roundSignificant(value) {
  return Number(value.toPrecision(SIGNIFICANT_DIGITS));
}

function copyOf(cell) {
  const out = { type: cell.type, value: cell.value ?? null };
  if (cell.formula !== undefined) out.formula = cell.formula;
  return out;
}

function numberCell(type, value) {
  return { type, value };
}

/** 等差判定：全部相邻差相同时返回差值，否则 null。 */
function constantDiff(values) {
  const step = values[1] - values[0];
  for (let i = 2; i < values.length; i += 1) {
    if (roundSignificant(values[i] - values[i - 1]) !== roundSignificant(step)) return null;
  }
  return step;
}

function linearFit(values) {
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, v) => sum + v, 0) / n;
  let numerator = 0;
  let denominator = 0;
  values.forEach((v, x) => {
    numerator += (x - meanX) * (v - meanY);
    denominator += (x - meanX) ** 2;
  });
  const slope = denominator === 0 ? 0 : numerator / denominator;
  return { intercept: meanY - slope * meanX, slope };
}

function trendGenerator(type, values) {
  const step = constantDiff(values);
  if (step !== null) return (p) => numberCell(type, roundSignificant(values[0] + step * p));
  const { intercept, slope } = linearFit(values);
  return (p) => numberCell(type, roundSignificant(intercept + slope * p));
}

// ---- 日期 ----

function epochSerial(date1904) {
  return date1904 ? UNIX_EPOCH_SERIAL_1900 - DATE1904_SERIAL_SHIFT : UNIX_EPOCH_SERIAL_1900;
}

function serialToParts(serial, date1904) {
  const whole = Math.floor(serial);
  const date = new Date((whole - epochSerial(date1904)) * MS_PER_DAY);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth(),
    day: date.getUTCDate(),
    fraction: serial - whole,
  };
}

function addMonths(parts, delta, date1904) {
  const total = parts.year * MONTHS_PER_YEAR + parts.month + delta;
  const year = Math.floor(total / MONTHS_PER_YEAR);
  const month = total - year * MONTHS_PER_YEAR;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(parts.day, lastDay);
  const whole = Date.UTC(year, month, day) / MS_PER_DAY + epochSerial(date1904);
  return roundSignificant(whole + parts.fraction);
}

function constantMonthStep(parts) {
  if (parts.length < 2) return null;
  const first = parts[0];
  if (parts.some((p) => p.day !== first.day || p.fraction !== first.fraction)) return null;
  const months = parts.map((p) => p.year * MONTHS_PER_YEAR + p.month);
  const step = constantDiff(months);
  return step === null || step === 0 ? null : step;
}

function dateGenerator(serials, date1904) {
  const parts = serials.map((s) => serialToParts(s, date1904));
  const monthStep = constantMonthStep(parts);
  if (monthStep !== null) {
    return (p) => numberCell(FILL_CELL_TYPE.DATE, addMonths(parts[0], monthStep * p, date1904));
  }
  return trendGenerator(FILL_CELL_TYPE.DATE, serials);
}

// ---- 内置序列 ----

function caseStyleOf(text) {
  const upper = text.toUpperCase();
  const lower = text.toLowerCase();
  if (upper === lower) return null;
  if (text === upper) return "upper";
  if (text === lower) return "lower";
  return null;
}

function applyCase(word, style) {
  if (style === "upper") return word.toUpperCase();
  if (style === "lower") return word.toLowerCase();
  return word;
}

/** 找第一个包含全部文本的内置序列（不区分大小写），返回序列和各自的序号。 */
function matchList(texts) {
  for (const list of FILL_LISTS) {
    const lowered = list.map((item) => item.toLowerCase());
    const indices = texts.map((t) => lowered.indexOf(String(t).trim().toLowerCase()));
    if (indices.every((i) => i >= 0)) return { list, indices };
  }
  return null;
}

function listGenerator(cells) {
  const match = matchList(cells.map((c) => c.value));
  if (!match) return null;
  const { list, indices } = match;
  const size = list.length;
  let step = 1;
  if (indices.length > 1) {
    step = mod(indices[1] - indices[0], size);
    for (let i = 2; i < indices.length; i += 1) {
      if (mod(indices[i] - indices[i - 1], size) !== step) return null;
    }
  }
  const style = caseStyleOf(String(cells[0].value));
  return (p) => ({
    type: FILL_CELL_TYPE.TEXT,
    value: applyCase(list[mod(indices[0] + step * p, size)], style),
  });
}

// ---- 带数字的文本 ----

function parseTextNumber(text) {
  const match = TEXT_NUMBER_RE.exec(String(text));
  if (!match) return null;
  const [, prefix, digits, suffix] = match;
  const width = digits.length > 1 && digits.startsWith(LEADING_ZERO) ? digits.length : 0;
  return { prefix, number: BigInt(digits), width, suffix };
}

function formatTextNumber(parsed, number) {
  const absolute = number < 0n ? -number : number;
  return `${parsed.prefix}${absolute.toString().padStart(parsed.width, LEADING_ZERO)}${parsed.suffix}`;
}

function textNumberGenerator(cells) {
  const parsed = cells.map((c) => parseTextNumber(c.value));
  if (parsed.some((p) => p === null)) return null;
  const [first] = parsed;
  if (parsed.some((p) => p.prefix !== first.prefix || p.suffix !== first.suffix)) return null;
  let step = 1n;
  if (parsed.length > 1) {
    step = parsed[1].number - parsed[0].number;
    for (let i = 2; i < parsed.length; i += 1) {
      if (parsed[i].number - parsed[i - 1].number !== step) return null;
    }
  }
  return (p) => ({
    type: FILL_CELL_TYPE.TEXT,
    value: formatTextNumber(first, first.number + step * BigInt(p)),
  });
}

// ---- 组装 ----

/** 混合类型时单个源格自成序列：cycle 是循环轮数（往上 / 往左为负）。 */
function stepElement(cell, cycle) {
  if (cycle === 0) return copyOf(cell);
  switch (cell.type) {
    case FILL_CELL_TYPE.NUMBER:
    case FILL_CELL_TYPE.DATE:
      return numberCell(cell.type, roundSignificant(Number(cell.value) + cycle));
    case FILL_CELL_TYPE.TEXT: {
      const generator = listGenerator([cell]) ?? textNumberGenerator([cell]);
      return generator ? generator(cycle) : copyOf(cell);
    }
    default:
      return copyOf(cell);
  }
}

function homogeneousGenerator(type, cells, mode, date1904) {
  const numbers = () => cells.map((c) => Number(c.value));
  switch (type) {
    case FILL_CELL_TYPE.NUMBER:
      if (cells.length > 1) return trendGenerator(type, numbers());
      if (mode === FILL_MODE.SERIES) return (p) => numberCell(type, roundSignificant(numbers()[0] + p));
      return (_p, index) => copyOf(cells[index]);
    case FILL_CELL_TYPE.DATE:
      return cells.length > 1
        ? dateGenerator(numbers(), date1904)
        : (p) => numberCell(type, roundSignificant(numbers()[0] + p));
    case FILL_CELL_TYPE.TEXT:
      return listGenerator(cells) ?? textNumberGenerator(cells);
    default:
      return null;
  }
}

function seriesGenerator(cells, mode, date1904) {
  const types = new Set(cells.map((c) => c.type));
  if (types.size === 1) {
    const generator = homogeneousGenerator(cells[0].type, cells, mode, date1904);
    if (generator) return generator;
  }
  return (p, index) => stepElement(cells[index], Math.floor(p / cells.length));
}

/**
 * cells：源格按表内顺序（从上到下 / 从左到右），每项 `{ type, value, formula? }`，type 取 FILL_CELL_TYPE。
 * count：要生成的格数。options.backward：往上 / 往左填。options.mode：FILL_MODE，缺省 auto。
 * options.date1904：工作簿用 1904 日期系统。
 *
 * 返回 count 项，第 j 项是离源区第 j+1 近的那格：`{ type, value, formula?, sourceIndex, offset }`。
 * sourceIndex 是照着哪个源格来的（样式也照它）；offset 是目标位置减源格位置（带符号，按格数），
 * 公式类结果的 formula 仍是源公式，由调用方按 offset 平移相对引用。
 */
export function extendFillLine(cells, count, options = {}) {
  const size = cells.length;
  if (size === 0 || count <= 0) return [];
  const mode = options.mode ?? FILL_MODE.AUTO;
  const date1904 = Boolean(options.date1904);
  const generate =
    mode === FILL_MODE.COPY
      ? (_p, index) => copyOf(cells[index])
      : seriesGenerator(cells, mode, date1904);
  const out = [];
  for (let j = 0; j < count; j += 1) {
    const position = options.backward ? -1 - j : size + j;
    const sourceIndex = mod(position, size);
    out.push({ ...generate(position, sourceIndex), sourceIndex, offset: position - sourceIndex });
  }
  return out;
}
