/**
 * 注音（w:ruby：日文假名、拼音注在字上方）。结构是 run 里套 run：
 *   <w:r><w:rPr/><w:ruby><w:rubyPr/><w:rt><w:r>注音</w:r></w:rt><w:rubyBase><w:r>被注字</w:r></w:rubyBase></w:ruby></w:r>
 * 正文口径只算被注字：w:rt 在遮蔽视图里整段遮掉（docx-nested.mjs），注音字放进 run.ruby，由版面层画在字上方。
 * run 扫描按嵌套配对（runMatchesOf），外层 run 不会被 w:rubyBase 里那层 run 截断；
 * 读路径（docx-paragraph.mjs）与写路径（docx-run-text.mjs）用同一份扫描，文字口径一致。
 */
import { attr, balancedNodeXml, currentProps, emptyNodeXml, nodes, numAttr, textOf } from "./docx-xml.mjs";
import { topLevelElements } from "./docx-nested.mjs";
import { parseRunStyle } from "./docx-theme.mjs";
import { finalRunStyle, styleIdFrom } from "./docx-styles.mjs";

const RUBY_OPEN = "<w:ruby";
const RUN_TAG = "w:r";

/** xml 里有没有注音（`<w:ruby>` 或带属性的 `<w:ruby …>`；w:rubyPr / w:rubyBase 只在 w:ruby 里出现）。 */
export function hasRuby(xml) {
  return String(xml).includes(RUBY_OPEN);
}

/**
 * 段落里的 run，形状与 `nodes(xml, "r")` 相同（match[0] 是 run 串、match.index 是偏移）。
 * 没有注音时就是 nodes(xml, "r")，逐字不变；有注音时按嵌套配对，自闭合的 `<w:r/>` 不算（与 nodes 一致）。
 */
export function runMatchesOf(xml) {
  const source = String(xml);
  if (!hasRuby(source)) return nodes(source, "r");
  return topLevelElements(source, [RUN_TAG])
    .filter((el) => el.end !== el.openEnd)
    .map((el) => {
      const match = [source.slice(el.start, el.end)];
      match.index = el.start;
      return match;
    });
}

/** run 的字符格式层：外层 run 的 w:rPr，再叠 w:rubyBase 里第一个 run 的 w:rPr（被注字自己的格式）。 */
export function rubyRunProps(runXml) {
  const at = String(runXml).indexOf(RUBY_OPEN);
  if (at < 0) return null;
  const outer = currentProps(runXml.slice(0, at), "rPr");
  const base = currentProps(balancedNodeXml(runXml.slice(at), "rubyBase"), "rPr");
  return { outer, base };
}

function rubyAlign(prXml) {
  return attr(emptyNodeXml(prXml, "rubyAlign"), "val") || undefined;
}

/**
 * 原始 run 串（不能是遮蔽串：w:rt 在那里已遮掉）→ DocxRunRuby；不是注音 run 时返回 null。
 * 注音字的格式：继承链（段落样式 / 文档默认）→ w:hps 字号 → w:rt 里第一个 run 的字符样式与直接格式。
 */
export function parseRuby(rawRunXml, inheritedRunStyle, styles, theme) {
  const source = String(rawRunXml);
  const at = source.indexOf(RUBY_OPEN);
  if (at < 0) return null;
  const rubyXml = balancedNodeXml(source.slice(at), "ruby");
  if (!rubyXml) return null;
  const prXml = balancedNodeXml(rubyXml, "rubyPr");
  const rtXml = balancedNodeXml(rubyXml, "rt");
  const rtRun = rtXml ? (nodes(rtXml, "r")[0]?.[0] ?? "") : "";
  const rtProps = currentProps(rtRun, "rPr");
  const rtStyleId = styleIdFrom(rtProps, "rStyle");
  const named = rtStyleId ? styles.resolve(rtStyleId).run : {};
  const hps = numAttr(emptyNodeXml(prXml, "hps"), "val");
  const raise = numAttr(emptyNodeXml(prXml, "hpsRaise"), "val");
  const align = rubyAlign(prXml);
  return {
    text: textOf(rtXml),
    style: finalRunStyle(inheritedRunStyle, hps ? { sizeHalfPt: hps } : {}, named, parseRunStyle(rtProps, theme)),
    ...(raise !== undefined ? { raiseHalfPt: raise } : {}),
    ...(align ? { align } : {}),
  };
}
