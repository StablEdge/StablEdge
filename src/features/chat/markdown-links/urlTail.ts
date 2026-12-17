import { FULLWIDTH_URL_TERMINATORS, URL_BACKPEDAL_RE } from "./constants";

const FULLWIDTH_TAIL_RE = new RegExp(`[${FULLWIDTH_URL_TERMINATORS}]+$`);

/** marked 的 ASCII 回退规则：反复剔除末尾句读与未配对的右括号，保留 `(…)` 成对括号。 */
export function backpedalUrl(url: string): string {
  let current = url;
  let previous: string;
  do {
    previous = current;
    current = URL_BACKPEDAL_RE.exec(current)?.[0] ?? "";
  } while (previous !== current);
  return current;
}

/** ASCII 回退 + 末尾全角标点，交替执行到不再变化（`a.）` → `a`）。 */
export function trimUrlTail(url: string): string {
  let current = url;
  let previous: string;
  do {
    previous = current;
    current = backpedalUrl(current).replace(FULLWIDTH_TAIL_RE, "");
  } while (previous !== current);
  return current;
}
