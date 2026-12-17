import type { SvgNodeModel, SvgShapeDocument } from "./svgShapeModel";

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

function attrsMarkup(attrs: Record<string, string | number>): string {
  return Object.entries(attrs)
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}="${escapeAttr(String(value))}"`)
    .join(" ");
}

function nodeMarkup(node: SvgNodeModel): string {
  const attrs = attrsMarkup(node.attrs);
  const children = node.children?.map(nodeMarkup).join("") ?? "";
  return `<${node.tag} ${attrs}>${children}</${node.tag}>`;
}

export function svgDocumentMarkup(doc: SvgShapeDocument): string {
  if (doc.nodes.length === 0) return "";
  const defs = doc.defs.length > 0 ? `<defs>${doc.defs.join("")}</defs>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.widthPx}" height="${
    doc.heightPx
  }" viewBox="0 0 ${doc.widthPx} ${doc.heightPx}" style="position:absolute;left:0;top:0;width:${
    doc.widthPx
  }px;height:${doc.heightPx}px;overflow:visible">${defs}${doc.nodes.map(nodeMarkup).join("")}</svg>`;
}
