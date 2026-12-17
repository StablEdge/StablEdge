// 在页面里量我方纸面：每段（正文段与单元格段）每行的页、段内偏移（比较口径）、行顶、基线（磅，相对纸面顶）。
// 比较口径与 com_lines.norm 一致：去掉空白与控制符；编号前缀、段落标记符号、批注栏不计。
// 文字换行（w:br）不计入偏移，但独占一行时算一行：WPS 逐字取行，换行符自己占的那一行也是一行。
const PX_TO_PT = 0.75;
const TEXT_BREAK = "\n";
const SPACE_RE = /[\s\u3000\u00a0\u200b]/;
const LAST_CONTROL_CODE = 0x1f;
/** 比较口径里不计的字符：空白与 C0 控制符。只传单个 UTF-16 码元。 */
function isSkipped(ch: string): boolean {
  return ch.charCodeAt(0) <= LAST_CONTROL_CODE || SPACE_RE.test(ch);
}
// 注音字（data-docx-ruby-text）画在被注字上方、不是正文：WPS 的段落文字里也没有它。
const EXCLUDE_SELECTOR =
  "[data-docx-numbering], [data-docx-review-mark], [data-docx-markup-rail], [data-docx-ruby-text]";
const PARA_SELECTOR = "[data-docx-block-id], [data-docx-para-id]";
// 锚定对象（文本框）里的段落不量：WPS 侧 doc.Paragraphs 只遍历主文档，文本框在别的 story。
const ANCHOR_SELECTOR = "[data-docx-anchor]";
// 纸面上的页眉 / 页脚层（DocxPageHeaderFooter）不量：同样是别的 story，而且每页重复。
const CHROME_SELECTOR = "[data-docx-page-chrome]";

interface CharBox {
  page: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  baseline: number;
}

interface MeasuredLine {
  page: number;
  normOffset: number;
  top: number;
  baseline: number;
  x: number;
}

const ascentCache = new Map<string, number>();

/** 字体 ascent（px）：空 inline-block 的下沿就是基线，减去同字体 inline 盒的上沿。 */
function ascentOf(style: CSSStyleDeclaration): number {
  const key = `${style.fontFamily}|${style.fontSize}|${style.fontWeight}|${style.fontStyle}`;
  const cached = ascentCache.get(key);
  if (cached !== undefined) return cached;
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;left:-9999px;top:0;line-height:normal;white-space:nowrap";
  const span = document.createElement("span");
  span.style.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  span.textContent = "字";
  const mark = document.createElement("span");
  mark.style.cssText = "display:inline-block;width:0;height:0";
  span.appendChild(mark);
  probe.appendChild(span);
  document.body.appendChild(probe);
  const ascent = mark.getBoundingClientRect().bottom - span.getBoundingClientRect().top;
  probe.remove();
  ascentCache.set(key, ascent);
  return ascent;
}

async function sha10(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 10);
}

function pageBoxes(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-docx-page]")).map(
    (el) => el.firstElementChild as HTMLElement,
  );
}

/** 段落在某页可见的字符（裁剪窗口外的不算）。返回 [比较口径字符, 盒] 列表；文字换行的 ch 为空串。 */
function visibleChars(paragraph: HTMLElement, pageIndex: number, pageTop: number, zoom: number) {
  const out: { ch: string; box: CharBox | null }[] = [];
  const clip = paragraph.closest<HTMLElement>("[data-docx-clip]")?.getBoundingClientRect() ?? null;
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(EXCLUDE_SELECTOR) || parent.closest(ANCHOR_SELECTOR)) continue;
    const ascent = ascentOf(getComputedStyle(parent));
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!;
      const isBreak = ch === TEXT_BREAK;
      if (!isBreak && isSkipped(ch)) continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      const mid = (r.top + r.bottom) / 2;
      const visible = r.height > 0 && (!clip || (mid >= clip.top && mid <= clip.bottom));
      const toPt = (y: number) => ((y - pageTop) / zoom) * PX_TO_PT;
      out.push({
        ch: isBreak ? "" : ch,
        box: visible
          ? { page: pageIndex, top: toPt(r.top), bottom: toPt(r.bottom), left: r.left, right: r.right, baseline: toPt(r.top + ascent * zoom) }
          : null,
      });
    }
  }
  return out;
}

function toLines(chars: { ch: string; box: CharBox | null }[], lines: MeasuredLine[], pageLeft: number, zoom: number) {
  let prev: CharBox | null = null;
  let offset = 0;
  for (const c of chars) {
    const isBreak = c.ch === "";
    const b = c.box;
    if (b) {
      const below = prev !== null && b.top >= prev.bottom - 0.5;
      // 文字换行跟在同一行文字后面时不起新行，也不当作「上一个字」；独占一行（或在段首）才算一行。
      const starts = !prev || below || (!isBreak && b.left < prev.right - 2);
      if (starts) {
        lines.push({ page: b.page, normOffset: offset, top: b.top, baseline: b.baseline, x: ((b.left - pageLeft) / zoom) * PX_TO_PT });
      } else if (!isBreak) {
        const line = lines[lines.length - 1]!;
        line.top = Math.min(line.top, b.top);
        line.baseline = Math.max(line.baseline, b.baseline);
      }
      if (starts || !isBreak) prev = b;
    }
    if (!isBreak) offset += 1;
  }
}

/** maxPages > 0：只量前 N 页（超长文档冒烟），pageCount 仍是全文页数。 */
export async function measureDocx(zoom = 1, maxPages = 0) {
  const allPages = pageBoxes();
  const pages = maxPages > 0 ? allPages.slice(0, maxPages) : allPages;
  const byId = new Map<string, { id: string; kind: string; text: string; lines: MeasuredLine[] }>();
  const order: string[] = [];
  pages.forEach((pageEl, pageIndex) => {
    const rect = pageEl.getBoundingClientRect();
    pageEl.querySelectorAll<HTMLElement>(PARA_SELECTOR).forEach((para) => {
      if (para.closest(ANCHOR_SELECTOR) || para.closest(CHROME_SELECTOR)) return;
      // 跨页重复的表格标题行只是显示：WPS 的段落行只在原位置那一页。
      if (para.closest("[data-docx-repeat]")) return;
      const inner = Array.from(para.querySelectorAll(PARA_SELECTOR));
      if (inner.some((el) => !el.closest(ANCHOR_SELECTOR))) return;
      const id = para.dataset.docxParaId ?? para.dataset.docxBlockId ?? "";
      const chars = visibleChars(para, pageIndex + 1, rect.top, zoom);
      let entry = byId.get(id);
      if (!entry) {
        entry = { id, kind: para.dataset.docxParaId ? "cell" : "p", text: chars.map((c) => c.ch).join(""), lines: [] };
        byId.set(id, entry);
        order.push(id);
      }
      toLines(chars, entry.lines, rect.left, zoom);
    });
  });
  const paragraphs = [];
  for (const id of order) {
    const e = byId.get(id)!;
    if (e.lines.length === 0) e.lines.push(emptyLine(id, pages, zoom));
    paragraphs.push({ id, kind: e.kind, len: e.text.length, hash: await sha10(e.text), text: e.text, lines: e.lines });
  }
  const sizes = Array.from(document.querySelectorAll<HTMLElement>("[data-docx-page]")).map((el) => el.dataset.pageSize);
  return { pageCount: allPages.length, pageSizes: sizes, paragraphs, lineEngine: lineEngineCheck(pages, zoom) };
}

// 自算断行自检（目标 0）：引擎段落的 DOM 行数 ≠ data-docx-lines，或非悬挂字右沿超出段落右沿，都计失配；
// 同时统计各退回原因的段数。跨页段落每页都渲染完整段，按 id 只查第一份。
const SELF_CHECK_TOLERANCE_PX = 0.5;

function domLineCheck(para: HTMLElement, zoom: number) {
  const right = para.getBoundingClientRect().right + SELF_CHECK_TOLERANCE_PX * zoom;
  const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let lines = 0;
  let overflow = 0;
  let prev: DOMRect | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(EXCLUDE_SELECTOR) || parent.closest(ANCHOR_SELECTOR)) continue;
    const hang = parent.closest("[data-docx-hang]") !== null;
    const text = node.textContent ?? "";
    // 按码位取字：代理对（emoji 等）拆成两半时各半的 rect 不可信，会把一行误数成两行。
    for (let i = 0; i < text.length; i += 1) {
      if (isSkipped(text[i]!)) continue;
      const step = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
      range.setStart(node, i);
      range.setEnd(node, i + step);
      i += step - 1;
      const r = range.getBoundingClientRect();
      if (r.height <= 0) continue;
      if (!prev || r.left < prev.right - 2 || r.top >= prev.bottom - 0.5) lines += 1;
      if (!hang && r.right > right) overflow += 1;
      prev = r;
    }
  }
  return { lines, overflow };
}

function lineEngineCheck(pages: HTMLElement[], zoom: number) {
  const seen = new Set<string>();
  const reasons: Record<string, number> = {};
  const mismatches: { id: string; expected: number; dom: number; overflow: number }[] = [];
  let checked = 0;
  for (const page of pages) {
    // 正文段落是 p[data-docx-block-id]，单元格段落是 div[data-docx-para-id]。
    page.querySelectorAll<HTMLElement>("[data-docx-line-engine]").forEach((para) => {
      const id = para.dataset.docxParaId ?? para.dataset.docxBlockId ?? "";
      if (seen.has(id) || para.closest(ANCHOR_SELECTOR) || para.closest(CHROME_SELECTOR)) return;
      seen.add(id);
      const reason = para.dataset.docxLineEngine ?? "";
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      if (reason !== "on") return;
      checked += 1;
      const expected = Number(para.dataset.docxLines ?? "0");
      const { lines, overflow } = domLineCheck(para, zoom);
      if (lines !== expected || overflow > 0) mismatches.push({ id, expected, dom: lines, overflow });
    });
  }
  return { checked, mismatched: mismatches.length, mismatches: mismatches.slice(0, 50), reasons };
}

/** 空段里第一个文字节点首字符的字盒顶（px）与所用字体的 ascent；没有文字节点或量不到高度时返回 null。 */
function placeholderBox(para: HTMLElement): { top: number; ascent: number } | null {
  const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest(EXCLUDE_SELECTOR) || parent.closest(ANCHOR_SELECTOR)) continue;
    if (!node.textContent) continue;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 1);
    const r = range.getBoundingClientRect();
    return r.height > 0 ? { top: r.top, ascent: ascentOf(getComputedStyle(parent)) } : null;
  }
  return null;
}

/**
 * 空段（只有占位空格）：行顶取占位空格的字盒顶，与有字的行同一口径（有字的行取的是字盒顶，不是行盒顶；
 * 原先空段取段落盒顶，比有字的行高出半个行距余量，空段前后的段间距一多一少）。量不到字盒时退回段落盒顶。
 */
function emptyLine(id: string, pages: HTMLElement[], zoom: number): MeasuredLine {
  for (let i = 0; i < pages.length; i += 1) {
    const para = pages[i]!.querySelector<HTMLElement>(`[data-docx-block-id="${id}"], [data-docx-para-id="${id}"]`);
    if (!para) continue;
    const page = pages[i]!.getBoundingClientRect();
    const r = para.getBoundingClientRect();
    const span = para.querySelector("span") ?? para;
    const s = span.getBoundingClientRect();
    const ascent = ascentOf(getComputedStyle(span));
    const toPt = (y: number) => ((y - page.top) / zoom) * PX_TO_PT;
    const glyph = placeholderBox(para);
    const top = glyph ? glyph.top : r.top;
    const baseline = glyph ? glyph.top + glyph.ascent * zoom : s.top + ascent * zoom;
    return { page: i + 1, normOffset: 0, top: toPt(top), baseline: toPt(baseline), x: ((r.left - page.left) / zoom) * PX_TO_PT };
  }
  return { page: 0, normOffset: 0, top: 0, baseline: 0, x: 0 };
}
