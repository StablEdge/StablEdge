/* pc.scroll_until 的「目标是否已在屏幕上」判定：控件选择器（ui_find）、正文文字（ui_text），或两者同时。
 * 纯逻辑：call / remaining 由调用方注入。只发只读宿主调用，每次调用的预算都不超过剩余时间。
 * - 只给控件选择器：ui_find 命中第 index 个、且有 box。
 * - 只给 text_contains：在容器（缺省窗口）里找屏幕上可见的这段文字（宿主 uia-text.cs：TextPattern 可见范围 FindText，
 *   没有 TextPattern 时找 Name 含这段文字、有 box 的后代）。
 * - 两者都给：先按选择器找到控件，再只在这个控件里找文字；两个都满足才算命中。 */

/* 每次找目标的预算：取剩余时间与上限中较小者；剩余时间不到下限就不再找，绝不按下限多跑。
 * 与 host-scroll.ps1 UI_TEXT_BUDGET_MIN_MS / UI_TEXT_BUDGET_MAX_MS、uia-text.cs BudgetMinMs / BudgetMaxMs 一致 */
export const FIND_MAX_TIMEOUT_MS = 5000;
export const FIND_MIN_TIMEOUT_MS = 500;
export const FIND_MAX_DEPTH = 40;
export const FIND_MAX_NODES = 6000;
/* 与 host-scroll.ps1 UI_TEXT_MAX_CHARS、uia-text.cs TextMaxChars 一致 */
export const TEXT_CONTAINS_MAX_CHARS = 200;
export const TEXT_CONTAINS_KEY = "text_contains";

const OP_FIND = "ui_find";
const OP_TEXT = "ui_text";

/* text_contains：不给 → null；给了必须是非空白字符串且不超过上限（大小写不敏感由宿主比较） */
export function parseTextContains(input, bad) {
  const v = input[TEXT_CONTAINS_KEY];
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.trim() === "") throw bad(`${TEXT_CONTAINS_KEY} 需要非空字符串`);
  if (v.length > TEXT_CONTAINS_MAX_CHARS) throw bad(`${TEXT_CONTAINS_KEY} 最多 ${TEXT_CONTAINS_MAX_CHARS} 个字符`);
  return v;
}

/* 调用方保证 remainingMs >= FIND_MIN_TIMEOUT_MS；预算不超过剩余时间 */
export function findBudget(remainingMs) { return Math.floor(Math.min(FIND_MAX_TIMEOUT_MS, remainingMs)); }

async function findControl(cfg, scope, remainingMs, call) {
  const r = await call(OP_FIND, {
    ...scope, ...cfg.target, max_results: cfg.index + 1,
    max_depth: FIND_MAX_DEPTH, max_nodes: FIND_MAX_NODES, timeout_ms: findBudget(remainingMs),
  });
  const hit = r?.matches?.[cfg.index];
  return hit && Array.isArray(hit.box) ? hit : null;
}

/* 宿主返回 found 且有 box 才算；预算耗尽（budget_exhausted）按没找到处理 */
async function findText(text, scope, remainingMs, call) {
  const r = await call(OP_TEXT, { ...scope, text, budget_ms: findBudget(remainingMs) });
  if (!r?.found || !Array.isArray(r.box)) return null;
  return { box: r.box, text: r.text ?? null, method: r.method ?? null, element: r.element ?? null };
}

/* 返回 null（没找到）或 { element, text_match? }。调用方保证进来时 remaining() >= FIND_MIN_TIMEOUT_MS；
 * 两者都给时第二次调用前再查一次剩余时间，不够就按没找到处理，交给主循环判 timeout */
export async function findVisible(cfg, scope, remaining, call) {
  const hasTarget = Object.keys(cfg.target).length > 0;
  if (!cfg.text) {
    const hit = await findControl(cfg, scope, remaining(), call);
    return hit ? { element: hit } : null;
  }
  if (!hasTarget) {
    const tm = await findText(cfg.text, scope, remaining(), call);
    return tm ? { element: tm.element, text_match: tm } : null;
  }
  const hit = await findControl(cfg, scope, remaining(), call);
  if (!hit?.ref || remaining() < FIND_MIN_TIMEOUT_MS) return null;
  const tm = await findText(cfg.text, { ref: hit.ref }, remaining(), call);
  return tm ? { element: hit, text_match: tm } : null;
}
