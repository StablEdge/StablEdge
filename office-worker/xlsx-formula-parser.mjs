/**
 * 公式词法 + 递归下降解析器：算术 / 幂 / 百分号 / 比较 / 字符串拼接（&），
 * 单元格、区间、整列引用（可带工作表前缀），函数调用交给函数库注册表。
 */

import { callFunction } from "./xlsx-formula-functions.mjs";
import {
  UnsupportedFormulaError,
  broadcast,
  columnIndex,
  compareOp,
  isError,
  numericOp,
  textValue,
} from "./xlsx-formula-values.mjs";

const TOKEN_RE =
  /\s*(?:('[^']+'|[^\s!+\-*/^&=<>(),:"']+)!)?(\$?[A-Z]{1,3}\$?(?:[1-9]\d*)?:\$?[A-Z]{1,3}\$?(?:[1-9]\d*)?|\$?[A-Z]{1,3}\$?[1-9]\d*(?![A-Za-z0-9_(])|\d+(?:\.\d+)?|"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_.]*|<>|<=|>=|[+\-*/^&=<>(),%])/y;
const RANGE_BODY_RE = /^([A-Z]{1,3})([1-9]\d*)?:([A-Z]{1,3})([1-9]\d*)?$/;
const CELL_BODY_RE = /^[A-Z]{1,3}[1-9]\d*$/;
const NUMBER_BODY_RE = /^\d+(?:\.\d+)?$/;
const COMPARE_OPS = new Set(["=", "<>", "<", ">", "<=", ">="]);
const PERCENT_DIVISOR = 100;

export function tokenize(expression) {
  const tokens = [];
  TOKEN_RE.lastIndex = 0;
  while (TOKEN_RE.lastIndex < expression.length) {
    const start = TOKEN_RE.lastIndex;
    const match = TOKEN_RE.exec(expression);
    if (!match || match.index !== start) {
      const rest = expression.slice(start).trim();
      if (!rest) break;
      throw new UnsupportedFormulaError(`token at ${start}`);
    }
    const [, sheetPrefix, body] = match;
    tokens.push({
      sheetPrefix: sheetPrefix ? sheetPrefix.replace(/^'|'$/g, "") : null,
      // 绝对引用（$A$1）与相对引用求值相同，去掉 $；字符串字面量原样保留。
      body: body.startsWith('"') ? body : body.replaceAll("$", ""),
    });
  }
  return tokens;
}

function rangeValue(body, sheet) {
  const match = body.toUpperCase().match(RANGE_BODY_RE);
  if (!match) throw new UnsupportedFormulaError(body);
  const [, startCol, startRowRaw, endCol, endRowRaw] = match;
  const startRow = startRowRaw ? Number(startRowRaw) : 1;
  const endRow = endRowRaw ? Number(endRowRaw) : Math.max(sheet.maxRow, 1);
  return {
    kind: "range",
    sheet,
    minCol: Math.min(columnIndex(startCol), columnIndex(endCol)),
    maxCol: Math.max(columnIndex(startCol), columnIndex(endCol)),
    minRow: Math.min(startRow, endRow),
    maxRow: Math.max(startRow, endRow),
  };
}

export class Parser {
  constructor(tokens, sheet, byName) {
    this.tokens = tokens;
    this.pos = 0;
    this.sheet = sheet;
    this.byName = byName;
  }

  done() {
    return this.pos >= this.tokens.length;
  }

  peek() {
    return this.tokens[this.pos] ?? null;
  }

  next() {
    return this.tokens[this.pos++] ?? null;
  }

  expect(body) {
    const token = this.next();
    if (!token || token.body !== body) throw new UnsupportedFormulaError(`expected ${body}`);
  }

  resolveSheet(prefix) {
    if (!prefix) return this.sheet;
    const sheet = this.byName.get(prefix);
    if (!sheet) throw new UnsupportedFormulaError(`sheet ${prefix}`);
    return sheet;
  }

  parseExpression() {
    const left = this.parseConcat();
    const op = this.peek()?.body;
    if (COMPARE_OPS.has(op)) {
      this.next();
      const right = this.parseConcat();
      return broadcast(left, right, (l, r) => compareOp(l, r, op));
    }
    return left;
  }

  parseConcat() {
    let left = this.parseAdditive();
    while (this.peek()?.body === "&") {
      this.next();
      const right = this.parseAdditive();
      left = broadcast(left, right, (l, r) =>
        isError(l) ? l : isError(r) ? r : `${textValue(l)}${textValue(r)}`,
      );
    }
    return left;
  }

  parseAdditive() {
    let left = this.parseTerm();
    while (this.peek()?.body === "+" || this.peek()?.body === "-") {
      const op = this.next().body;
      const right = this.parseTerm();
      left = broadcast(left, right, (l, r) =>
        numericOp(l, r, (a, b) => (op === "+" ? a + b : a - b)),
      );
    }
    return left;
  }

  parseTerm() {
    let left = this.parsePower();
    while (this.peek()?.body === "*" || this.peek()?.body === "/") {
      const op = this.next().body;
      const right = this.parsePower();
      left = broadcast(left, right, (l, r) =>
        numericOp(l, r, (a, b) => (op === "*" ? a * b : a / b)),
      );
    }
    return left;
  }

  parsePower() {
    let left = this.parseUnary();
    while (this.peek()?.body === "^") {
      this.next();
      const right = this.parseUnary();
      left = broadcast(left, right, (l, r) => numericOp(l, r, (a, b) => a ** b));
    }
    return left;
  }

  parseUnary() {
    if (this.peek()?.body === "-") {
      this.next();
      const value = this.parseUnary();
      return broadcast(value, 0, (v) => numericOp(v, 0, (a) => -a));
    }
    if (this.peek()?.body === "+") {
      this.next();
      return this.parseUnary();
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let value = this.parsePrimary();
    while (this.peek()?.body === "%") {
      this.next();
      value = broadcast(value, 0, (v) => numericOp(v, 0, (a) => a / PERCENT_DIVISOR));
    }
    return value;
  }

  parsePrimary() {
    const token = this.next();
    if (!token) throw new UnsupportedFormulaError("eof");
    const { sheetPrefix, body } = token;
    if (body === "(") {
      const inner = this.parseExpression();
      this.expect(")");
      return inner;
    }
    if (body.startsWith('"')) return body.slice(1, -1).replaceAll('""', '"');
    if (NUMBER_BODY_RE.test(body)) return Number(body);
    if (RANGE_BODY_RE.test(body)) return rangeValue(body, this.resolveSheet(sheetPrefix));
    if (CELL_BODY_RE.test(body)) {
      return { kind: "cell", sheet: this.resolveSheet(sheetPrefix), ref: body.toUpperCase() };
    }
    if (this.peek()?.body === "(") {
      this.next();
      return this.parseFunction(body.toUpperCase());
    }
    if (/^(TRUE|FALSE)$/i.test(body)) return body.toUpperCase() === "TRUE";
    throw new UnsupportedFormulaError(body);
  }

  parseFunction(name) {
    const args = [];
    if (this.peek()?.body !== ")") {
      args.push(this.parseExpression());
      while (this.peek()?.body === ",") {
        this.next();
        args.push(this.parseExpression());
      }
    }
    this.expect(")");
    return callFunction(name, args);
  }
}
