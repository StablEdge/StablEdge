/**
 * 校验用的底层守卫：正向白名单的键检查、字符串安全检查、函数值检查。
 *
 * 校验失败统一抛 `ChartSpecError`，由 `validateChartSpec` 在最外层收成 `{ ok: false }`；
 * 这样逐层下钻时不必每层都判一次返回值。
 */
import {
  CHART_ERROR,
  CHART_FUNCTION_TEXT_RE,
  CHART_REMOTE_URL_RE,
  CHART_UNSAFE_TEXT_RE,
  type ChartErrorCode,
} from "./constants";

export class ChartSpecError extends Error {
  readonly code: ChartErrorCode;
  constructor(code: ChartErrorCode, reason: string) {
    super(reason);
    this.code = code;
  }
}

export function fail(code: ChartErrorCode, reason: string): never {
  throw new ChartSpecError(code, reason);
}

export type PlainObject = Record<string, unknown>;

/** 只认 JSON 里会出现的普通对象：数组、函数、带原型的类实例都不算。 */
export function isPlainObject(value: unknown): value is PlainObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 函数值一律拒绝：直接传进来的对象（非 JSON.parse 结果）可能带函数。 */
export function rejectFunction(value: unknown, path: string): void {
  if (typeof value === "function") fail(CHART_ERROR.FUNCTION_VALUE, `${path}: function value`);
}

export function requireObject(value: unknown, path: string): PlainObject {
  rejectFunction(value, path);
  if (!isPlainObject(value)) fail(CHART_ERROR.NOT_OBJECT, `${path}: expected object`);
  return value;
}

/** 正向白名单：出现任何没列出的键都拒绝（含 `__proto__`、库原生字段）。 */
export function rejectUnknownKeys(
  value: PlainObject,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(value)) {
    rejectFunction(value[key], `${path}.${key}`);
    if (!allowed.includes(key)) fail(CHART_ERROR.UNKNOWN_KEY, `${path}.${key}: unknown key`);
  }
}

/**
 * 任何进入图表的字符串都过这一道：长度上限、HTML / 脚本协议、远程 URL、函数源码。
 * 图表只画在 Canvas 上，这些字符串本不会被当成 HTML 执行；拒绝它们是为了不让
 * 「看起来是数据、其实是载荷」的内容进入图、表、CSV 和降级文本的任何一条出口。
 */
export function checkText(value: string, path: string, maxChars: number): string {
  if ([...value].length > maxChars) {
    fail(CHART_ERROR.TOO_LARGE, `${path}: longer than ${maxChars} chars`);
  }
  if (CHART_FUNCTION_TEXT_RE.test(value))
    fail(CHART_ERROR.FUNCTION_VALUE, `${path}: function text`);
  if (CHART_REMOTE_URL_RE.test(value)) fail(CHART_ERROR.REMOTE_URL, `${path}: remote url`);
  if (CHART_UNSAFE_TEXT_RE.test(value)) fail(CHART_ERROR.UNSAFE_CONTENT, `${path}: html or script`);
  return value;
}

export function requireText(value: unknown, path: string, maxChars: number): string {
  rejectFunction(value, path);
  if (typeof value !== "string" || !value.trim()) {
    fail(CHART_ERROR.INVALID_FIELD, `${path}: expected non-empty string`);
  }
  return checkText(value, path, maxChars);
}

export function optionalText(value: unknown, path: string, maxChars: number): string | undefined {
  return value === undefined ? undefined : requireText(value, path, maxChars);
}
