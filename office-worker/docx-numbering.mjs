import { attr, emptyNodeXml, nodeXml } from "./docx-xml.mjs";

export function parseNumbering(numberingXml) {
  const abstractLevels = new Map();
  const styleRefs = new Map();
  for (const abstractXml of numberingXml.matchAll(/<w:abstractNum\b[^>]*>[\s\S]*?<\/w:abstractNum>/g)) {
    const abstractId = attr(abstractXml[0], "abstractNumId");
    const levels = new Map();
    for (const lvl of abstractXml[0].matchAll(/<w:lvl\b[^>]*>[\s\S]*?<\/w:lvl>/g)) {
      const lvlXml = lvl[0];
      const ilvl = Number(attr(lvlXml, "ilvl")) || 0;
      const level = {
        start: Number(attr(emptyNodeXml(lvlXml, "start"), "val")) || 1,
        format: attr(emptyNodeXml(lvlXml, "numFmt"), "val") || "decimal",
        text: attr(emptyNodeXml(lvlXml, "lvlText"), "val") || "%1.",
        styleId: attr(emptyNodeXml(lvlXml, "pStyle"), "val") || "",
      };
      levels.set(ilvl, level);
      if (level.styleId) styleRefs.set(level.styleId, { abstractId, ilvl });
    }
    if (abstractId) abstractLevels.set(abstractId, levels);
  }

  const nums = new Map();
  for (const numXml of numberingXml.matchAll(/<w:num\b[^>]*>[\s\S]*?<\/w:num>/g)) {
    const numId = attr(numXml[0], "numId");
    const abstractId = attr(emptyNodeXml(numXml[0], "abstractNumId"), "val");
    if (numId && abstractId) nums.set(numId, abstractId);
  }

  const styleMap = new Map();
  for (const [styleId, ref] of styleRefs) {
    const numId = [...nums.entries()].find(([, abstractId]) => abstractId === ref.abstractId)?.[0];
    if (numId) styleMap.set(styleId, { numId, ilvl: ref.ilvl });
  }

  return { abstractLevels, nums, styleMap };
}

export function numberingRefFrom(pPr, paragraphStyleId, numbering) {
  const numPr = nodeXml(pPr, "numPr");
  const numId = attr(emptyNodeXml(numPr, "numId"), "val");
  if (numId) {
    return {
      numId,
      ilvl: Number(attr(emptyNodeXml(numPr, "ilvl"), "val")) || 0,
    };
  }
  return paragraphStyleId ? numbering.styleMap.get(paragraphStyleId) ?? null : null;
}

function chineseNumber(value) {
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (value <= 10) return value === 10 ? "十" : digits[value];
  if (value < 20) return `十${digits[value % 10]}`;
  if (value < 100) {
    const ones = value % 10;
    return `${digits[Math.floor(value / 10)]}十${ones ? digits[ones] : ""}`;
  }
  return String(value);
}

function formatNumber(value, format) {
  if (format === "bullet") return "•";
  if (format === "chineseCounting" || format === "chineseCountingThousand") return chineseNumber(value);
  if (format === "lowerLetter") return String.fromCharCode(96 + ((value - 1) % 26) + 1);
  if (format === "upperLetter") return String.fromCharCode(64 + ((value - 1) % 26) + 1);
  return String(value);
}

export function nextNumberingText(ref, numbering, counters) {
  if (!ref?.numId) return null;
  const abstractId = numbering.nums.get(String(ref.numId));
  const level = numbering.abstractLevels.get(abstractId)?.get(ref.ilvl);
  if (!level) return null;
  const key = `${ref.numId}:${ref.ilvl}`;
  const next = (counters.get(key) ?? (level.start - 1)) + 1;
  counters.set(key, next);
  if (level.format === "bullet") return formatNumber(next, level.format);
  return level.text.replace(/%1/g, formatNumber(next, level.format));
}
