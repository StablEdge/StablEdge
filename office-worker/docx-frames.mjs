/**
 * 图文框段落（w:framePr，常见的居中页码）：从部件的流里拿出来单独输出。WPS 实测（hf_frame）：
 * - 图文框不占流的高度，在流里只是一个零高度的记号；before = 它后面那个流块的序号（在最后时 = 流块总数）。
 * - 连着的、framePr 相同的几段是同一个框。
 * 定位属性照文件原值输出（长度是 twips，取整），没写的不输出；缺省值由版面层按实测结算。
 */
import { currentProps } from "./docx-xml.mjs";
import { scanBlocks } from "./docx-nested.mjs";

const LENGTHS = Object.freeze({ w: "widthTwips", h: "heightTwips", x: "xTwips", y: "yTwips" });
const NAMES = Object.freeze({
  hRule: "heightRule",
  hAnchor: "hAnchor",
  vAnchor: "vAnchor",
  xAlign: "xAlign",
  yAlign: "yAlign",
  wrap: "wrap",
});

/** 段落自己写的 w:framePr 标签；没有（或不是段落）时为 ""。 */
function framePrOf(block) {
  if (block.tag !== "p") return "";
  return currentProps(block.xml, "pPr").match(/<w:framePr\b[^>]*>/)?.[0] ?? "";
}

function attrsOf(tag) {
  return new Map([...tag.matchAll(/\sw:(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

function frameLayout(attrs) {
  const out = {};
  for (const [name, key] of Object.entries(LENGTHS)) {
    const value = attrs.has(name) && attrs.get(name) !== "" ? Number(attrs.get(name)) : NaN;
    if (Number.isFinite(value)) out[key] = Math.round(value);
  }
  for (const [name, key] of Object.entries(NAMES)) {
    if (attrs.get(name)) out[key] = attrs.get(name);
  }
  return out;
}

/**
 * 部件 XML → { flowXml, frames }：flowXml 是去掉图文框段落后的内容（其余顶层块按原顺序拼回），
 * frames 是 [{ before, xml, layout }]（xml 为框内各段原文拼接）。
 */
export function splitFrames(partXml) {
  const flow = [];
  const frames = [];
  let open = null;
  for (const block of scanBlocks(partXml)) {
    const tag = framePrOf(block);
    if (!tag) {
      flow.push(block.xml);
      open = null;
      continue;
    }
    const attrs = attrsOf(tag);
    const key = [...attrs].map(([name, value]) => `${name}=${value}`).sort().join(" ");
    if (open?.key === key) {
      open.frame.xml += block.xml;
    } else {
      open = { key, frame: { before: flow.length, xml: block.xml, layout: frameLayout(attrs) } };
      frames.push(open.frame);
    }
  }
  return { flowXml: flow.join(""), frames };
}
