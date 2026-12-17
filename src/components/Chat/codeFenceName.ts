const NAMED_ATTR_RE = /\b(?:title|file(?:name)?|path)\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const PATH_LIKE_RE = /[\\/]|\.[A-Za-z0-9]+$/;

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** 从围栏信息串里取文件名（`ts:src/a.ts`、`title="a.py"`、`src/a.ts`）；取不到时给语言名。 */
export function fenceDisplayName(info: string): { file: string | null; lang: string } {
  const tokens = info.split(/\s+/);
  const first = tokens[0] ?? "";
  const colon = first.indexOf(":");
  const lang = colon === -1 ? first : first.slice(0, colon);
  const named = NAMED_ATTR_RE.exec(info);
  if (named) return { file: basename(named[1] ?? named[2] ?? named[3]), lang };
  if (colon !== -1 && colon < first.length - 1) {
    return { file: basename(first.slice(colon + 1)), lang };
  }
  const pathToken = tokens.slice(1).find((token) => PATH_LIKE_RE.test(token));
  if (pathToken) return { file: basename(pathToken), lang };
  if (first.includes(".")) return { file: basename(first), lang: "" };
  return { file: null, lang };
}

/** 已写出的行数，末尾换行不算新的一行。 */
export function countCodeLines(body: string): number {
  if (!body) return 0;
  return body.replace(/\n$/, "").split("\n").length;
}
