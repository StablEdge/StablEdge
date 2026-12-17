/**
 * OOXML part 关系（.rels）解析（纯解析，无 React）。
 *
 * 媒体（图片）、图表等都需「part → _rels → r:id → 目标 part 路径」，统一在此一处实现
 * （DRY），避免各模块重复 normalizePath/relsPathOf。
 */
import type JSZip from "jszip";

function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, "application/xml");
}

/** 以 baseDir 为基准把相对 target 归一为 zip 内完整路径（处理 ../ 与 ./）。 */
export function normalizePath(baseDir: string, target: string): string {
  const parts = `${baseDir}/${target}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
}

/** part → 其 _rels/<name>.rels 路径。 */
export function relsPathOf(partName: string): string {
  const slash = partName.lastIndexOf("/");
  return `${partName.slice(0, slash)}/_rels/${partName.slice(slash + 1)}.rels`;
}

/** part 所在目录。 */
export function dirOf(partName: string): string {
  return partName.slice(0, partName.lastIndexOf("/"));
}

export interface PptxRelationship {
  id: string;
  type: string;
  /** 已就 part 目录归一为 zip 内完整路径。 */
  target: string;
}

/** 读取某 part 的关系表：id → {type, 完整目标路径}。无 .rels 返回空表。 */
export async function partRelationships(
  zip: JSZip,
  partName: string,
): Promise<Map<string, PptxRelationship>> {
  const out = new Map<string, PptxRelationship>();
  const xml = await zip.file(relsPathOf(partName))?.async("string");
  if (!xml) return out;
  const rels = parseXml(xml).getElementsByTagName("Relationship");
  const base = dirOf(partName);
  for (let i = 0; i < rels.length; i += 1) {
    const rel = rels.item(i);
    const id = rel?.getAttribute("Id");
    const target = rel?.getAttribute("Target");
    if (!id || !target) continue;
    out.set(id, { id, type: rel?.getAttribute("Type") ?? "", target: normalizePath(base, target) });
  }
  return out;
}
