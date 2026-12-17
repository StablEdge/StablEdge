/**
 * 段内文本按 run 改写的公共内核（docx / pptx 共用）。
 *
 * 调用方把段落拆成有序 unit：`{ start, end, text, editable, tpl }`，start/end 是 unit 在
 * 段落 XML 中的偏移，text 是它对段落文本的贡献（与 inspect 口径一致），editable 表示
 * 可以按文本重建（纯文本 run、换行等）；图片、域等为不可编辑 unit。
 *
 * 新旧段落文本取公共前后缀，只改中间变化区间：
 * - 变化区间只落在可编辑 unit 上：逐个 unit 重写，各自保留原格式（tpl）。
 * - 变化区间压到不可编辑 unit（如域结果文本）：只把被压到的 unit 合并成一个 run，
 *   格式取其中第一个文本 run，没有就取整段第一个文本 run，再没有就用段落默认格式。
 * - 纯插入：并入左侧（其次右侧）相邻的文本 run；都没有时新建 run。
 * 区间外的 unit 与没有文本贡献的 unit（图片等）一律不动。
 */

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function commonPrefix(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i += 1;
  // 不在代理对中间切开，否则两半会落进不同 run。
  if (i > 0 && isHighSurrogate(a.charCodeAt(i - 1))) i -= 1;
  return i;
}

export function commonSuffix(a, b, prefix) {
  const limit = Math.min(a.length, b.length) - prefix;
  let i = 0;
  while (i < limit && a[a.length - 1 - i] === b[b.length - 1 - i]) i += 1;
  if (i > 0 && isLowSurrogate(a.charCodeAt(a.length - i))) i -= 1;
  return i;
}

function withTextOffsets(units) {
  let offset = 0;
  return units.map((unit) => {
    const s = offset;
    offset += unit.text.length;
    return { ...unit, s, e: offset };
  });
}

function overlapping(spans, a, b) {
  return spans.filter((u) => {
    if (u.text.length === 0) return false;
    return a < b ? u.s < b && u.e > a : u.s < a && u.e > a;
  });
}

function rewriteEach(hit, a, b, ins, render) {
  const last = hit.length - 1;
  return hit.map((u, i) => {
    let text = "";
    if (i === 0) text += u.text.slice(0, a - u.s) + ins;
    if (i === last) text += u.text.slice(b - u.s);
    // 文本删空的 run 也保留（空 run 合法）：同一 ChangeSet 里后续 op 的 run_id 序号不漂移。
    return { start: u.start, end: u.end, xml: render(u.tpl, text) };
  });
}

function mergeLocal(spans, hit, a, b, ins, ctx) {
  const first = hit[0];
  const last = hit[hit.length - 1];
  const text = first.text.slice(0, a - first.s) + ins + last.text.slice(b - last.s);
  const tpl =
    hit.find((u) => u.editable)?.tpl ?? spans.find((u) => u.editable)?.tpl ?? ctx.defaultTpl;
  // 不可编辑 unit 只去掉文本，图片、域标记等其余子元素留在原处（ctx.strip 由文档类型提供）。
  // 被合并掉的可编辑 run 留成空 run，理由同 rewriteEach。
  const rest = (u) => (u.editable ? ctx.render(u.tpl, "") : (ctx.strip?.(u) ?? ""));
  return hit.map((u, i) => ({
    start: u.start,
    end: u.end,
    xml: i === 0 ? ctx.render(tpl, text) + (u.editable ? "" : rest(u)) : rest(u),
  }));
}

function insertAtBoundary(spans, a, ins, ctx) {
  const left = spans.findLast((u) => u.editable && u.e === a && u.s < a);
  if (left) return [{ start: left.start, end: left.end, xml: ctx.render(left.tpl, left.text + ins) }];
  const right = spans.find((u) => u.editable && u.s === a);
  if (right) return [{ start: right.start, end: right.end, xml: ctx.render(right.tpl, ins + right.text) }];
  const tpl = spans.find((u) => u.editable)?.tpl ?? ctx.defaultTpl;
  const pos = spans.find((u) => u.s >= a && u.text.length > 0)?.start ?? ctx.tailOffset;
  return [{ start: pos, end: pos, xml: ctx.render(tpl, ins) }];
}

/**
 * 产出段落 XML 的替换片段列表（按 start 升序，互不重叠）；文本没变时返回空数组。
 * ctx: { render(tpl, text) => xml, defaultTpl, tailOffset, strip?(unit) => xml }。
 */
export function planParagraphText(units, newText, ctx) {
  const spans = withTextOffsets(units);
  const oldText = spans.map((u) => u.text).join("");
  const next = String(newText ?? "");
  if (oldText === next) return [];
  const a = commonPrefix(oldText, next);
  const suffix = commonSuffix(oldText, next, a);
  const b = oldText.length - suffix;
  const ins = next.slice(a, next.length - suffix);
  const hit = overlapping(spans, a, b);
  if (hit.length === 0) return insertAtBoundary(spans, a, ins, ctx);
  if (hit.every((u) => u.editable)) return rewriteEach(hit, a, b, ins, ctx.render);
  return mergeLocal(spans, hit, a, b, ins, ctx);
}

/** 把 planParagraphText 的片段应用到 XML（从后往前拼，偏移不失效）。 */
export function applyEdits(xml, edits) {
  let out = xml;
  for (const edit of [...edits].sort((x, y) => y.start - x.start)) {
    out = `${out.slice(0, edit.start)}${edit.xml}${out.slice(edit.end)}`;
  }
  return out;
}
