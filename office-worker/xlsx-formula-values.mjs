/**
 * 公式引擎的值模型：错误哨兵、单元格 / 区间 / 数组引用、标量强制转换与数组广播。
 * 解析器（xlsx-formula-parser.mjs）与函数库（xlsx-formula-fn-*.mjs）共用。
 */

const ERROR_CODES = new Set(["#N/A", "#DIV/0!", "#VALUE!", "#NUM!", "#REF!", "#NAME?", "#NULL!"]);
const RESULT_DECIMALS = 10;

export class UnsupportedFormulaError extends Error {}

export function makeError(code) {
  return { kind: "error", code };
}

export function isError(value) {
  return Boolean(value) && typeof value === "object" && value.kind === "error";
}

export function isArray(value) {
  return Boolean(value) && typeof value === "object" && value.kind === "array";
}

export function isRange(value) {
  return Boolean(value) && typeof value === "object" && value.kind === "range";
}

export function isCell(value) {
  return Boolean(value) && typeof value === "object" && value.kind === "cell";
}

export function columnIndex(label) {
  let value = 0;
  for (const ch of label.toUpperCase()) value = value * 26 + (ch.charCodeAt(0) - 64);
  return value - 1;
}

export function columnLabel(index) {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

export function cellText(sheet, row, col) {
  return sheet.values.get(`${columnLabel(col)}${row}`) ?? "";
}

export function formatScalar(value) {
  if (value === null || value === undefined) return "";
  if (isError(value)) return value.code;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "#DIV/0!";
    return String(Number(value.toFixed(RESULT_DECIMALS)));
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

/** 顶层结果若是数组（旧式数组公式的隐式交集），取首个元素展示。 */
export function firstScalar(value) {
  return isArray(value) ? (value.values[0] ?? "") : value;
}

/** 区间/数组 → 扁平值数组（行优先）；标量返回 null。 */
export function toValuesArray(value) {
  if (isArray(value)) return value.values;
  if (isRange(value)) {
    const values = [];
    for (let row = value.minRow; row <= value.maxRow; row += 1) {
      for (let col = value.minCol; col <= value.maxCol; col += 1) {
        values.push(cellText(value.sheet, row, col));
      }
    }
    return values;
  }
  return null;
}

/** 单元格文本若是错误码（引用了含错单元格），还原为错误哨兵传播。 */
export function coerceScalar(value) {
  if (typeof value === "string" && ERROR_CODES.has(value.trim())) return makeError(value.trim());
  return value;
}

export function dereference(value) {
  if (isCell(value)) return coerceScalar(value.sheet.values.get(value.ref) ?? "");
  if (isRange(value)) throw new UnsupportedFormulaError("range as scalar");
  return value;
}

/** 标量 op 或数组广播：任一侧为数组/区间时逐元素运算。 */
export function broadcast(left, right, fn) {
  const leftArr = toValuesArray(left);
  const rightArr = toValuesArray(right);
  if (!leftArr && !rightArr) return fn(dereference(left), dereference(right));
  const length = Math.max(leftArr?.length ?? 0, rightArr?.length ?? 0);
  const leftScalar = leftArr ? null : dereference(left);
  const rightScalar = rightArr ? null : dereference(right);
  const values = [];
  for (let i = 0; i < length; i += 1) {
    values.push(
      fn(
        leftArr ? coerceScalar(leftArr[i]) : leftScalar,
        rightArr ? coerceScalar(rightArr[i]) : rightScalar,
      ),
    );
  }
  return { kind: "array", values };
}

/** 严格数值：非数值文本 → #VALUE! 哨兵（不抛错，让 IFERROR 可捕获）。 */
export function strictNumber(value) {
  if (isError(value)) return value;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  const text = String(value ?? "").trim();
  if (text === "") return 0;
  const number = Number(text);
  return Number.isFinite(number) ? number : makeError("#VALUE!");
}

/** 数值二元运算：错误传播、除零 → #DIV/0!。 */
export function numericOp(left, right, fn) {
  const ln = strictNumber(left);
  if (isError(ln)) return ln;
  const rn = strictNumber(right);
  if (isError(rn)) return rn;
  const result = fn(ln, rn);
  return Number.isFinite(result) ? result : makeError("#DIV/0!");
}

export function textValue(value) {
  if (value === null || value === undefined) return "";
  if (isError(value)) return value.code;
  if (typeof value === "number") return formatScalar(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

export function maybeNumber(value) {
  if (isError(value)) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return null;
  const text = String(value ?? "").trim();
  if (text === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/** 数组语义下的宽松数值：文本/布尔按 Excel 数组运算习惯折算，异常记 0。 */
export function softNumber(value) {
  if (typeof value === "boolean") return value ? 1 : 0;
  return maybeNumber(value) ?? 0;
}

export function isTruthy(value) {
  if (isError(value)) return false;
  if (typeof value === "boolean") return value;
  const number = maybeNumber(value);
  if (number !== null) return number !== 0;
  return String(value ?? "").toUpperCase() === "TRUE";
}

export function compareValues(left, right, op) {
  const ln = maybeNumber(left);
  const rn = maybeNumber(right);
  let cmp;
  if (ln !== null && rn !== null) {
    cmp = ln === rn ? 0 : ln < rn ? -1 : 1;
  } else {
    const ls = textValue(left).toLowerCase();
    const rs = textValue(right).toLowerCase();
    cmp = ls === rs ? 0 : ls < rs ? -1 : 1;
  }
  if (op === "=") return cmp === 0;
  if (op === "<>") return cmp !== 0;
  if (op === "<") return cmp < 0;
  if (op === ">") return cmp > 0;
  if (op === "<=") return cmp <= 0;
  return cmp >= 0;
}

export function compareOp(left, right, op) {
  if (isError(left)) return left;
  if (isError(right)) return right;
  return compareValues(left, right, op);
}

/** 第一个实参为区间/数组的所有标量值（含空与文本）。 */
export function argValues(args) {
  const values = [];
  for (const arg of args) {
    const arr = toValuesArray(arg);
    if (arr) values.push(...arr);
    else values.push(dereference(arg));
  }
  return values;
}

/** 聚合入参 → 数值列表：数组里跳过布尔与非数值文本（Excel 聚合口径）。 */
export function argNumbers(args) {
  const numbers = [];
  for (const arg of args) {
    const values = toValuesArray(arg);
    if (values) {
      for (const value of values) {
        const number = maybeNumber(value);
        if (number !== null) numbers.push(number);
      }
      continue;
    }
    const number = maybeNumber(dereference(arg));
    if (number !== null) numbers.push(number);
  }
  return numbers;
}

export function asRange(value) {
  if (isRange(value)) return value;
  if (isCell(value)) {
    const address = value.ref.toUpperCase().match(/^([A-Z]+)([1-9]\d*)$/);
    if (!address) throw new UnsupportedFormulaError(value.ref);
    const col = columnIndex(address[1]);
    const row = Number(address[2]);
    return { kind: "range", sheet: value.sheet, minCol: col, maxCol: col, minRow: row, maxRow: row };
  }
  throw new UnsupportedFormulaError("range expected");
}

/** 非区间实参（如数组表达式）→ #VALUE! 哨兵，让 IFERROR 能兜底。 */
export function asRangeSoft(value) {
  try {
    return asRange(value);
  } catch {
    return makeError("#VALUE!");
  }
}
