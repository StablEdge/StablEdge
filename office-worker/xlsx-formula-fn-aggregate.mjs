/**
 * 聚合与条件聚合函数：SUM/AVERAGE/MAX/MIN/COUNT、COUNTA/COUNTBLANK、SUMPRODUCT、
 * COUNTIF/SUMIF/AVERAGEIF、COUNTIFS/SUMIFS/AVERAGEIFS/MAXIFS/MINIFS、LARGE/SMALL、RANK。
 */

import {
  argNumbers,
  argValues,
  asRangeSoft,
  cellText,
  compareValues,
  dereference,
  isError,
  isTruthy,
  makeError,
  maybeNumber,
  softNumber,
  strictNumber,
  textValue,
  toValuesArray,
} from "./xlsx-formula-values.mjs";

function basicAggregate(args, name) {
  const numbers = argNumbers(args);
  if (name === "COUNT") return numbers.length;
  if (numbers.length === 0) return 0;
  const sum = numbers.reduce((total, value) => total + value, 0);
  if (name === "SUM") return sum;
  if (name === "AVERAGE") return sum / numbers.length;
  if (name === "MAX") return Math.max(...numbers);
  return Math.min(...numbers);
}

/** COUNTIF/SUMIF 条件：数字、比较前缀（>=10）或含 * ? 通配符的文本。 */
function criteriaMatcher(criteria) {
  const text = textValue(criteria).trim();
  const compare = text.match(/^(<>|<=|>=|<|>|=)(.*)$/);
  if (compare && compare[2] !== "" && maybeNumber(compare[2]) !== null) {
    const target = Number(compare[2]);
    const op = compare[1];
    return (value) => {
      const number = maybeNumber(value);
      return number !== null && compareValues(number, target, op);
    };
  }
  const numeric = maybeNumber(text);
  if (numeric !== null) {
    return (value) => maybeNumber(value) === numeric;
  }
  const pattern = new RegExp(
    `^${text.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`,
    "i",
  );
  return (value) => pattern.test(String(value ?? ""));
}

/**
 * COUNTIF/SUMIF 的条件参数可为数组（如 SUMIF(C:C,产品目录!A2:A13,G:G)），
 * 此时按条件逐个求值返回数组（Excel 数组公式语义）。
 */
function withCriteria(criteriaArg, evaluate) {
  const criteriaArr = toValuesArray(criteriaArg);
  if (criteriaArr) {
    return { kind: "array", values: criteriaArr.map((c) => evaluate(criteriaMatcher(c))) };
  }
  const criteria = dereference(criteriaArg);
  if (isError(criteria)) return criteria;
  return evaluate(criteriaMatcher(criteria));
}

function countIf(args) {
  const range = asRangeSoft(args[0]);
  if (isError(range)) return range;
  return withCriteria(args[1], (matcher) => {
    let count = 0;
    for (let row = range.minRow; row <= range.maxRow; row += 1) {
      for (let col = range.minCol; col <= range.maxCol; col += 1) {
        if (matcher(cellText(range.sheet, row, col))) count += 1;
      }
    }
    return count;
  });
}

function sumIf(args, name) {
  const range = asRangeSoft(args[0]);
  if (isError(range)) return range;
  const sumRange = args.length > 2 ? asRangeSoft(args[2]) : range;
  if (isError(sumRange)) return sumRange;
  return withCriteria(args[1], (matcher) => {
    let sum = 0;
    let count = 0;
    for (let row = range.minRow; row <= range.maxRow; row += 1) {
      for (let col = range.minCol; col <= range.maxCol; col += 1) {
        if (!matcher(cellText(range.sheet, row, col))) continue;
        const target = cellText(
          sumRange.sheet,
          sumRange.minRow + (row - range.minRow),
          sumRange.minCol + (col - range.minCol),
        );
        const number = maybeNumber(target);
        if (number !== null) {
          sum += number;
          count += 1;
        }
      }
    }
    if (name === "SUMIF") return sum;
    return count > 0 ? sum / count : makeError("#DIV/0!");
  });
}

/**
 * COUNTIFS / SUMIFS / AVERAGEIFS / MAXIFS / MINIFS 通用实现：
 * 逐位置对齐所有条件区间，全部命中才纳入统计。
 */
function ifsAggregate(args, name) {
  const hasValueRange = name !== "COUNTIFS";
  const valueRange = hasValueRange ? asRangeSoft(args[0]) : null;
  if (valueRange && isError(valueRange)) return valueRange;
  const pairs = [];
  for (let i = hasValueRange ? 1 : 0; i < args.length; i += 2) {
    if (i + 1 >= args.length) return makeError("#VALUE!");
    const range = asRangeSoft(args[i]);
    if (isError(range)) return range;
    const criteria = dereference(args[i + 1]);
    if (isError(criteria)) return criteria;
    pairs.push({ range, matcher: criteriaMatcher(criteria) });
  }
  if (pairs.length === 0) return makeError("#VALUE!");
  const base = pairs[0].range;
  const numbers = [];
  let count = 0;
  for (let dr = 0; dr <= base.maxRow - base.minRow; dr += 1) {
    for (let dc = 0; dc <= base.maxCol - base.minCol; dc += 1) {
      const hit = pairs.every((pair) =>
        pair.matcher(cellText(pair.range.sheet, pair.range.minRow + dr, pair.range.minCol + dc)),
      );
      if (!hit) continue;
      count += 1;
      if (valueRange) {
        const number = maybeNumber(
          cellText(valueRange.sheet, valueRange.minRow + dr, valueRange.minCol + dc),
        );
        if (number !== null) numbers.push(number);
      }
    }
  }
  if (name === "COUNTIFS") return count;
  const sum = numbers.reduce((total, value) => total + value, 0);
  if (name === "SUMIFS") return sum;
  if (name === "AVERAGEIFS") return numbers.length > 0 ? sum / numbers.length : makeError("#DIV/0!");
  if (numbers.length === 0) return 0;
  return name === "MAXIFS" ? Math.max(...numbers) : Math.min(...numbers);
}

function sumProduct(args) {
  const arrays = args.map((arg) => toValuesArray(arg));
  const length = Math.max(...arrays.map((arr, i) => arr?.length ?? (args[i] === undefined ? 0 : 1)), 0);
  let sum = 0;
  for (let i = 0; i < length; i += 1) {
    let product = 1;
    for (let a = 0; a < args.length; a += 1) {
      const arr = arrays[a];
      product *= softNumber(arr ? arr[i] : dereference(args[a]));
    }
    sum += product;
  }
  return sum;
}

function largeSmall(args, name) {
  const numbers = argNumbers([args[0]]).sort((a, b) => (name === "LARGE" ? b - a : a - b));
  const k = strictNumber(dereference(args[1]));
  if (isError(k)) return k;
  const index = Math.trunc(k);
  if (index < 1 || index > numbers.length) return makeError("#NUM!");
  return numbers[index - 1];
}

function rank(args) {
  const target = strictNumber(dereference(args[0]));
  if (isError(target)) return target;
  const numbers = argNumbers([args[1]]);
  const ascending = args.length > 2 && isTruthy(dereference(args[2]));
  const sorted = [...numbers].sort((a, b) => (ascending ? a - b : b - a));
  const position = sorted.indexOf(target);
  return position >= 0 ? position + 1 : makeError("#N/A");
}

export const AGGREGATE_FUNCTIONS = new Map([
  ...["SUM", "AVERAGE", "MAX", "MIN", "COUNT"].map((name) => [name, basicAggregate]),
  ["COUNTA", (args) => argValues(args).filter((value) => textValue(value).trim() !== "").length],
  ["COUNTBLANK", (args) => argValues(args).filter((value) => textValue(value).trim() === "").length],
  ["SUMPRODUCT", sumProduct],
  ["COUNTIF", countIf],
  ["SUMIF", sumIf],
  ["AVERAGEIF", sumIf],
  ...["COUNTIFS", "SUMIFS", "AVERAGEIFS", "MAXIFS", "MINIFS"].map((name) => [name, ifsAggregate]),
  ["LARGE", largeSmall],
  ["SMALL", largeSmall],
  ["RANK", rank],
  ["RANK.EQ", rank],
]);
