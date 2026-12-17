/** 标量函数：逻辑（IF/IFERROR/IFNA/AND/OR/NOT）、日期、数学、文本。 */

import {
  argValues,
  broadcast,
  dereference,
  firstScalar,
  isError,
  isTruthy,
  makeError,
  maybeNumber,
  numericOp,
  strictNumber,
  textValue,
  toValuesArray,
} from "./xlsx-formula-values.mjs";

const EXCEL_EPOCH_OFFSET_DAYS = 25569; // 序列号 → Unix epoch 天数差
const MS_PER_DAY = 86400000;
const TEXT_DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/;

/** 序列号或文本日期 → {y, m, d}；解析失败返回 null。 */
function dateParts(value) {
  const serial = maybeNumber(value);
  if (serial !== null && serial > 0) {
    const date = new Date(Math.round((serial - EXCEL_EPOCH_OFFSET_DAYS) * MS_PER_DAY));
    return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
  }
  const match = String(value ?? "").match(TEXT_DATE_RE);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

function dateSerial(year, month, day) {
  return Math.round(Date.UTC(year, month - 1, day) / MS_PER_DAY) + EXCEL_EPOCH_OFFSET_DAYS;
}

function roundTo(value, digits, mode) {
  const factor = 10 ** Math.trunc(digits);
  const scaled = value * factor;
  if (mode === "up") return (scaled >= 0 ? Math.ceil(scaled) : Math.floor(scaled)) / factor;
  if (mode === "down") return Math.trunc(scaled) / factor;
  return Math.round(scaled) / factor;
}

/** 一元数值函数的通用包装：广播 + 错误传播。 */
function numericUnary(arg, fn) {
  return broadcast(arg, 0, (value) => {
    const number = strictNumber(value);
    if (isError(number)) return number;
    const result = fn(number);
    return Number.isFinite(result) ? result : makeError("#NUM!");
  });
}

function textUnary(fn) {
  return (args) => broadcast(args[0], 0, (v) => (isError(v) ? v : fn(textValue(v))));
}

function ifFn(args) {
  const condition = args[0];
  const conditionArr = toValuesArray(condition);
  const whenTrue = args.length > 1 ? args[1] : true;
  const whenFalse = args.length > 2 ? args[2] : false;
  if (conditionArr) {
    const trueArr = toValuesArray(whenTrue);
    const falseArr = toValuesArray(whenFalse);
    return {
      kind: "array",
      values: conditionArr.map((value, i) =>
        isTruthy(value)
          ? (trueArr ? trueArr[i] : dereference(whenTrue))
          : (falseArr ? falseArr[i] : dereference(whenFalse)),
      ),
    };
  }
  const scalar = dereference(condition);
  if (isError(scalar)) return scalar;
  return isTruthy(scalar) ? dereference(whenTrue) : dereference(whenFalse);
}

function ifErrorFn(args, name) {
  const value = firstScalar(dereference(args[0]));
  const caught = isError(value) && (name === "IFERROR" || value.code === "#N/A");
  return caught ? dereference(args.length > 1 ? args[1] : "") : value;
}

function andOr(args, name) {
  let sawTrue = false;
  let sawFalse = false;
  for (const value of argValues(args)) {
    if (isError(value)) return value;
    if (isTruthy(value)) sawTrue = true;
    else sawFalse = true;
  }
  return name === "AND" ? !sawFalse : sawTrue;
}

function dateFn(args) {
  const parts = args.map((arg) => strictNumber(dereference(arg)));
  const error = parts.find((part) => isError(part));
  if (error) return error;
  return dateSerial(parts[0], parts[1] ?? 1, parts[2] ?? 1);
}

function todayFn() {
  const now = new Date();
  return dateSerial(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

function datePartFn(args, name) {
  return broadcast(args[0], 0, (value) => {
    if (isError(value)) return value;
    const parts = dateParts(value);
    if (!parts) return makeError("#VALUE!");
    return name === "YEAR" ? parts.y : name === "MONTH" ? parts.m : parts.d;
  });
}

function roundFn(args, name) {
  const digits = args.length > 1 ? strictNumber(dereference(args[1])) : 0;
  if (isError(digits)) return digits;
  const mode = name === "ROUNDUP" ? "up" : name === "ROUNDDOWN" ? "down" : "nearest";
  return numericUnary(args[0], (value) => roundTo(value, digits, mode));
}

function sliceFn(args, name) {
  const value = dereference(args[0]);
  if (isError(value)) return value;
  const text = textValue(value);
  const first = args.length > 1 ? strictNumber(dereference(args[1])) : 1;
  if (isError(first)) return first;
  if (name === "LEFT") return text.slice(0, Math.trunc(first));
  if (name === "RIGHT") return text.slice(Math.max(text.length - Math.trunc(first), 0));
  const length = args.length > 2 ? strictNumber(dereference(args[2])) : 0;
  if (isError(length)) return length;
  return text.slice(Math.trunc(first) - 1, Math.trunc(first) - 1 + Math.trunc(length));
}

function concatFn(args) {
  let text = "";
  for (const value of argValues(args)) {
    if (isError(value)) return value;
    text += textValue(value);
  }
  return text;
}

function textFn(args) {
  const value = dereference(args[0]);
  return isError(value) ? value : textValue(value);
}

export const SCALAR_FUNCTIONS = new Map([
  ["IF", ifFn],
  ["IFERROR", ifErrorFn],
  ["IFNA", ifErrorFn],
  ["AND", andOr],
  ["OR", andOr],
  ["NOT", (args) => {
    const value = dereference(args[0]);
    return isError(value) ? value : !isTruthy(value);
  }],
  ["DATE", dateFn],
  ["TODAY", todayFn],
  ["YEAR", datePartFn],
  ["MONTH", datePartFn],
  ["DAY", datePartFn],
  ["ABS", (args) => numericUnary(args[0], Math.abs)],
  ["INT", (args) => numericUnary(args[0], Math.floor)],
  ["SQRT", (args) => numericUnary(args[0], Math.sqrt)],
  ["ROUND", roundFn],
  ["ROUNDUP", roundFn],
  ["ROUNDDOWN", roundFn],
  ["MOD", (args) => broadcast(args[0], args[1], (l, r) => numericOp(l, r, (a, b) => a - Math.floor(a / b) * b))],
  ["POWER", (args) => broadcast(args[0], args[1], (l, r) => numericOp(l, r, (a, b) => a ** b))],
  ["LEN", (args) => broadcast(args[0], 0, (v) => (isError(v) ? v : textValue(v).length))],
  ["TRIM", textUnary((text) => text.trim())],
  ["UPPER", textUnary((text) => text.toUpperCase())],
  ["LOWER", textUnary((text) => text.toLowerCase())],
  ["LEFT", sliceFn],
  ["RIGHT", sliceFn],
  ["MID", sliceFn],
  ["CONCATENATE", concatFn],
  ["CONCAT", concatFn],
  ["TEXT", textFn],
]);
