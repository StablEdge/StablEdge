/**
 * 语义化版本比较（SemVer 2.0 的应用子集）。
 *
 * 只覆盖本应用实际使用形态：`主.次.修订` + 可选预发布后缀（如 `-beta` /
 * `-beta.1`）。build metadata（`+xxx`）忽略。无法解析的数值段按 0 处理，
 * 保证比较是全序、永不抛错——公告未读判定不能因一条坏版本号崩溃。
 */

interface ParsedVersion {
  /** major / minor / patch，缺省补 0。 */
  core: [number, number, number];
  /** 预发布段（`-` 之后按 `.` 切分）；正式版为空数组。 */
  pre: string[];
}

const CORE_SEGMENTS = 3;

function parseVersion(version: string): ParsedVersion {
  const cleaned = version.trim().replace(/^v/i, "").split("+")[0];
  const [corePart, ...preParts] = cleaned.split("-");
  const core = corePart.split(".").map((seg) => {
    const n = Number.parseInt(seg, 10);
    return Number.isFinite(n) ? n : 0;
  });
  while (core.length < CORE_SEGMENTS) core.push(0);
  const preRaw = preParts.join("-");
  const pre = preRaw ? preRaw.split(".") : [];
  return { core: [core[0], core[1], core[2]], pre };
}

const NUMERIC_PRE = /^\d+$/;

function comparePre(a: string[], b: string[]): number {
  // 正式版（无预发布）大于任何预发布版本。
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;

  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i];
    const y = b[i];
    // 段数更少者更小（`beta` < `beta.1`）。
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = NUMERIC_PRE.test(x);
    const yn = NUMERIC_PRE.test(y);
    if (xn && yn) {
      const nx = Number.parseInt(x, 10);
      const ny = Number.parseInt(y, 10);
      if (nx !== ny) return nx < ny ? -1 : 1;
    } else if (xn !== yn) {
      // 数字标识符优先级低于非数字标识符。
      return xn ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** 比较两个版本号；返回 <0 / 0 / >0 对应 a 小于 / 等于 / 大于 b。 */
export function compareSemver(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < CORE_SEGMENTS; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
  }
  return comparePre(pa.pre, pb.pre);
}

/** `candidate` 是否严格高于 `baseline`。 */
export function isNewerVersion(candidate: string, baseline: string): boolean {
  return compareSemver(candidate, baseline) > 0;
}

/** 返回两者中较高的版本号（相等时返回 a）。 */
export function maxVersion(a: string, b: string): string {
  return compareSemver(a, b) >= 0 ? a : b;
}
