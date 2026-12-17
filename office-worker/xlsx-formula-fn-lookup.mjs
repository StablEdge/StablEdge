/** 查找函数：VLOOKUP / HLOOKUP / INDEX / MATCH。 */

import {
  asRange,
  asRangeSoft,
  cellText,
  coerceScalar,
  dereference,
  isCell,
  isError,
  makeError,
  maybeNumber,
  softNumber,
  strictNumber,
  textValue,
  toValuesArray,
} from "./xlsx-formula-values.mjs";

const MATCH_EXACT = 0;
const MATCH_DEFAULT_TYPE = 1;

function sameLookupValue(lookup, candidate) {
  const lookupNumber = maybeNumber(lookup);
  const candidateNumber = maybeNumber(candidate);
  return lookupNumber !== null && candidateNumber !== null
    ? candidateNumber === lookupNumber
    : String(candidate).toLowerCase() === textValue(lookup).toLowerCase();
}

function scalarVlookup(lookup, range, colOffset) {
  if (isError(lookup)) return lookup;
  for (let row = range.minRow; row <= range.maxRow; row += 1) {
    if (sameLookupValue(lookup, cellText(range.sheet, row, range.minCol))) {
      return coerceScalar(cellText(range.sheet, row, range.minCol + colOffset));
    }
  }
  return makeError("#N/A");
}

function scalarHlookup(lookup, range, rowOffset) {
  if (isError(lookup)) return lookup;
  for (let col = range.minCol; col <= range.maxCol; col += 1) {
    if (sameLookupValue(lookup, cellText(range.sheet, range.minRow, col))) {
      return coerceScalar(cellText(range.sheet, range.minRow + rowOffset, col));
    }
  }
  return makeError("#N/A");
}

function lookupFn(args, name) {
  const range = asRangeSoft(args[1]);
  if (isError(range)) return range;
  const offsetArg = strictNumber(dereference(args[2]));
  if (isError(offsetArg)) return offsetArg;
  const offset = Math.trunc(offsetArg) - 1;
  const withinRange =
    name === "VLOOKUP" ? range.minCol + offset <= range.maxCol : range.minRow + offset <= range.maxRow;
  if (offset < 0 || !withinRange) return makeError("#REF!");
  // HLOOKUP 是 VLOOKUP 的转置：沿首行找，取第 offset 行；只支持标量查找值。
  if (name === "HLOOKUP") return scalarHlookup(dereference(args[0]), range, offset);
  const lookupArr = toValuesArray(args[0]);
  if (lookupArr) {
    return { kind: "array", values: lookupArr.map((value) => scalarVlookup(value, range, offset)) };
  }
  return scalarVlookup(dereference(args[0]), range, offset);
}

function indexFn(args) {
  const range = asRangeSoft(args[0]);
  if (isError(range)) return range;
  const rowIndex = strictNumber(dereference(args[1]));
  if (isError(rowIndex)) return rowIndex;
  if (Math.trunc(rowIndex) < 1) return makeError("#VALUE!");
  const colArg = args.length > 2 ? strictNumber(dereference(args[2])) : 1;
  if (isError(colArg)) return colArg;
  return coerceScalar(
    cellText(range.sheet, range.minRow + Math.trunc(rowIndex) - 1, range.minCol + Math.trunc(colArg) - 1),
  );
}

function matchFn(args) {
  const lookup = dereference(args[0]);
  if (isError(lookup)) return lookup;
  const matchType = args.length > 2 ? Math.trunc(softNumber(dereference(args[2]))) : MATCH_DEFAULT_TYPE;
  const values = toValuesArray(isCell(args[1]) ? asRange(args[1]) : args[1]);
  if (!values) return makeError("#VALUE!");
  if (matchType === MATCH_EXACT) {
    const index = values.findIndex((value) => sameLookupValue(lookup, value));
    return index >= 0 ? index + 1 : makeError("#N/A");
  }
  // 近似匹配：matchType=1 找 <= lookup 的最后一个；-1 找 >= 的最后一个（假定有序）。
  const lookupNumber = maybeNumber(lookup);
  let best = -1;
  for (let i = 0; i < values.length; i += 1) {
    const candidate = maybeNumber(values[i]);
    if (candidate === null || lookupNumber === null) continue;
    if ((matchType > 0 && candidate <= lookupNumber) || (matchType < 0 && candidate >= lookupNumber)) {
      best = i;
    }
  }
  return best >= 0 ? best + 1 : makeError("#N/A");
}

export const LOOKUP_FUNCTIONS = new Map([
  ["VLOOKUP", lookupFn],
  ["HLOOKUP", lookupFn],
  ["INDEX", indexFn],
  ["MATCH", matchFn],
]);
