/**
 * 正文图片部件：关系（document.xml.rels 里的 image 关系）→ zip 内路径（OPC 规则：相对 word/ 解析，
 * 以 / 开头为包内绝对路径，.. / . 段归一，路径大小写不敏感、可带 %XX 转义）→ 数据与真实格式。
 *
 * - 格式按文件头魔数判定（扩展名与内容不一致很常见：.png 里装 JPEG、.jpeg 里装 EMF），认不出再看扩展名。
 * - drawable：浏览器 <img> 能直接画的格式（png / jpeg / gif / bmp / webp / svg）；EMF / WMF / TIFF 等画不了，
 *   渲染层按版式尺寸画占位框，版面高度不变。
 * - 外链图片（TargetMode="External"）不读数据，同样画占位框。
 * 引用方（a:blip r:embed、v:imagedata r:id）只记关系 id；同一关系只出一条，按首次引用的文档顺序编号。
 */
import { attr } from "./docx-xml.mjs";
import { REL_TYPE_IMAGE } from "./docx-constants.mjs";
import { resolveRelTarget } from "./docx-parts.mjs";

const DRAWABLE = new Set(["image/png", "image/jpeg", "image/gif", "image/bmp", "image/webp", "image/svg+xml"]);
const EXTENSION_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  dib: "image/bmp",
  webp: "image/webp",
  svg: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
  emf: "image/x-emf",
  wmf: "image/x-wmf",
  wdp: "image/vnd.ms-photo",
  jxr: "image/vnd.ms-photo",
};

function startsWith(bytes, signature, offset = 0) {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, i) => bytes[offset + i] === value);
}

function ascii(bytes, from, to) {
  return String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));
}

/** 文件头魔数 → MIME；认不出返回 null。 */
export function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(bytes, 0, 4) === "GIF8") return "image/gif";
  if (ascii(bytes, 0, 2) === "BM") return "image/bmp";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return "image/tiff";
  if (startsWith(bytes, [0x49, 0x49, 0xbc])) return "image/vnd.ms-photo";
  // EMF：EMR_HEADER 记录类型 1，签名 " EMF" 在偏移 40。
  if (startsWith(bytes, [0x01, 0x00, 0x00, 0x00]) && ascii(bytes, 40, 44) === " EMF") return "image/x-emf";
  // WMF：可放置头 0x9AC6CDD7，或无头的 METAHEADER（type 1/2，头长 9 个字）。
  if (startsWith(bytes, [0xd7, 0xcd, 0xc6, 0x9a])) return "image/x-wmf";
  if ((bytes[0] === 0x01 || bytes[0] === 0x02) && startsWith(bytes, [0x00, 0x09, 0x00], 1)) return "image/x-wmf";
  const head = ascii(bytes, 0, 512).replace(/^\uFEFF/, "").trimStart();
  if (/^<(\?xml|svg|!DOCTYPE svg)/i.test(head) && /<svg\b/i.test(head)) return "image/svg+xml";
  return null;
}

function extensionMime(path) {
  const ext = String(path).split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
  return EXTENSION_MIME[ext] ?? null;
}

/** zip 里找部件：先原名，再按 %XX 解码，最后大小写不敏感（OPC 部件名大小写不敏感）。 */
function zipEntry(zip, path) {
  const direct = zip.file(path);
  if (direct) return { file: direct, path };
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // 非法转义：保持原样。
  }
  if (decoded !== path && zip.file(decoded)) return { file: zip.file(decoded), path: decoded };
  const lower = decoded.toLowerCase();
  const hit = Object.keys(zip.files).find((name) => name.toLowerCase() === lower && !zip.files[name].dir);
  return hit ? { file: zip.file(hit), path: hit } : { file: null, path };
}

/** document.xml.rels 里的图片关系：Id → { target, external }。 */
export function imageRelationships(relsXml) {
  const rels = new Map();
  for (const m of String(relsXml ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    if (attr(m[0], "Type") !== REL_TYPE_IMAGE) continue;
    rels.set(attr(m[0], "Id"), { target: attr(m[0], "Target"), external: attr(m[0], "TargetMode") === "External" });
  }
  return rels;
}

/** 文档里引用到的图片关系 id（a:blip r:embed / r:link、v:imagedata r:id），按首次出现顺序去重。 */
export function referencedImageRelIds(docXml) {
  const ids = [];
  const seen = new Set();
  for (const m of String(docXml).matchAll(/<(a:blip|v:imagedata)\b[^>]*>/g)) {
    const tag = m[0];
    const id = m[1] === "a:blip" ? attr(tag, "r:embed") || attr(tag, "r:link") : attr(tag, "r:id");
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * 正文图片列表：[{ kind, id, relationshipId, path, dataBase64, mime, drawable }]。
 * 关系缺失 / 部件缺失时 dataBase64 为空、mime 为 null、drawable=false（渲染层画占位框）。
 */
export async function parseDocumentImages(zip, relsXml, docXml) {
  const rels = imageRelationships(relsXml);
  const out = [];
  for (const relId of referencedImageRelIds(docXml)) {
    const rel = rels.get(relId);
    const external = rel?.external ?? false;
    const resolved = rel && !external ? zipEntry(zip, resolveRelTarget(rel.target)) : { file: null, path: rel?.target ?? "" };
    const bytes = resolved.file ? await resolved.file.async("uint8array") : null;
    const mime = (bytes && sniffImageMime(bytes)) ?? (bytes ? extensionMime(resolved.path) : null);
    out.push({
      kind: "image",
      id: `img${out.length}`,
      relationshipId: relId,
      path: resolved.path,
      dataBase64: bytes ? Buffer.from(bytes).toString("base64") : "",
      mime,
      drawable: Boolean(bytes && mime && DRAWABLE.has(mime)),
      ...(external ? { external: true } : {}),
    });
  }
  return out;
}
