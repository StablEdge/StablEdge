/**
 * 括号配对与括号数比对（纯逻辑，供 check-i18n-parens 与 vitest 共用）。
 * 半角 `()` 与全角 `（）` 都算括号；只检查，不改写任何文案。
 */

const OPEN = new Set(["(", "（"]);
const CLOSE = new Set([")", "）"]);

/** 半角加全角，左右分别计数。 */
export function countParens(text) {
  let open = 0;
  let close = 0;
  for (const ch of String(text)) {
    if (OPEN.has(ch)) open++;
    else if (CLOSE.has(ch)) close++;
  }
  return { open, close };
}

const PAIR_OF = { ")": "(", "）": "（" };

/**
 * 单个值的括号配对问题（不和基准比数量）：
 * - `extra-close`：右括号前没有可配的左括号（含「)(」顺序颠倒、多出的右括号残尾）；
 * - `mixed`：半角左括号配全角右括号或反之；
 * - `unclosed`：左括号直到结尾都没闭合。
 * @returns {("extra-close" | "mixed" | "unclosed")[]} 无问题时为空数组
 */
export function parenPairIssues(text) {
  const stack = [];
  /** @type {("extra-close" | "mixed" | "unclosed")[]} */
  const issues = [];
  for (const ch of String(text)) {
    if (OPEN.has(ch)) stack.push(ch);
    else if (CLOSE.has(ch)) {
      if (stack.length === 0) issues.push("extra-close");
      else if (stack.pop() !== PAIR_OF[ch]) issues.push("mixed");
    }
  }
  if (stack.length > 0) issues.push("unclosed");
  return [...new Set(issues)];
}

/**
 * 门禁用：同一 key 在基准与目标里的括号数差异。只比较双方都是字符串的 key
 * （缺 key / 多 key 由 check-i18n-keys 负责）。
 * @returns {{ key: string, base: { open: number, close: number }, target: { open: number, close: number } }[]}
 */
export function parenMismatches(base, target) {
  const out = [];
  for (const [key, value] of Object.entries(base)) {
    const other = target[key];
    if (typeof value !== "string" || typeof other !== "string") continue;
    const b = countParens(value);
    const t = countParens(other);
    if (b.open !== t.open || b.close !== t.close) out.push({ key, base: b, target: t });
  }
  return out;
}

/**
 * --strict 清单分类：`dangling`（右括号多于左括号，残尾）、`fewer`（括号总数少于基准）、
 * `more`（其余，即括号总数多于或等于基准但左右分布不同）。
 */
export function classifyMismatch({ base, target }) {
  if (target.close > target.open) return "dangling";
  if (target.open + target.close < base.open + base.close) return "fewer";
  return "more";
}
