import { INVISIBLE_CODE_POINT_RANGES } from "./constants";

const HEX_WIDTH = 4;

function isInvisible(codePoint: number): boolean {
  return INVISIBLE_CODE_POINT_RANGES.some(([lo, hi]) => codePoint >= lo && codePoint <= hi);
}

/**
 * 把控制字符、零宽字符和 bidi 控制符（见 `INVISIBLE_CODE_POINT_RANGES`）换成字面的 `\uXXXX`，
 * 其余字符（含 `\n`）原样保留。审批卡展示命令、参数、路径、URL 时一律经过这里，
 * 保证用户看到的就是将要执行的内容。
 */
export function toVisibleText(value: string): string {
  let out = "";
  for (const ch of value) {
    const codePoint = ch.codePointAt(0) ?? 0;
    out += isInvisible(codePoint)
      ? `\\u${codePoint.toString(16).toUpperCase().padStart(HEX_WIDTH, "0")}`
      : ch;
  }
  return out;
}
