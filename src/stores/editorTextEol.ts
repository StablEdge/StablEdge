/**
 * 换行无关的文本比较。
 *
 * Monaco 会把混合的 CRLF / LF 统一成一种换行；编辑器回传的内容与磁盘原文只差换行时，
 * 不能据此把标签判成「未保存」，否则之后的自动重载会一直跳过它。
 */
const EOL_RE = /\r\n?/g;

/** 把 CRLF / CR 统一成 LF。 */
export function normalizeEol(text: string): string {
  return text.replace(EOL_RE, "\n");
}

/** 两段文本在统一换行后是否相同。 */
export function sameTextIgnoringEol(a: string, b: string): boolean {
  return a === b || normalizeEol(a) === normalizeEol(b);
}
