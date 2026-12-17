/** 从字体文件的 name 表读显示名。读不出时用文件名。 */

const NAME_ID_FAMILY = 1;
const NAME_ID_TYPOGRAPHIC_FAMILY = 16;

function u16(data: Uint8Array, offset: number): number {
  return ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
}

function u32(data: Uint8Array, offset: number): number {
  return (
    (((data[offset] ?? 0) << 24) |
      ((data[offset + 1] ?? 0) << 16) |
      ((data[offset + 2] ?? 0) << 8) |
      (data[offset + 3] ?? 0)) >>>
    0
  );
}

function tagAt(data: Uint8Array, offset: number): string {
  return String.fromCharCode(
    data[offset] ?? 0,
    data[offset + 1] ?? 0,
    data[offset + 2] ?? 0,
    data[offset + 3] ?? 0,
  );
}

function decodeName(bytes: Uint8Array, platform: number): string {
  try {
    const text =
      platform === 3 || platform === 0
        ? new TextDecoder("utf-16be").decode(bytes)
        : new TextDecoder("latin1").decode(bytes);
    return text.split("\u0000").join("").trim();
  } catch {
    return "";
  }
}

function readNameTable(table: Uint8Array): string | null {
  if (table.length < 6) return null;
  const count = u16(table, 2);
  const stringOffset = u16(table, 4);
  const found: Array<{ id: number; platform: number; text: string }> = [];
  for (let index = 0; index < count; index += 1) {
    const record = 6 + index * 12;
    if (record + 12 > table.length) break;
    const platform = u16(table, record);
    const nameId = u16(table, record + 6);
    if (nameId !== NAME_ID_TYPOGRAPHIC_FAMILY && nameId !== NAME_ID_FAMILY) continue;
    const length = u16(table, record + 8);
    const offset = u16(table, record + 10);
    const start = stringOffset + offset;
    if (start + length > table.length) continue;
    const text = decodeName(table.subarray(start, start + length), platform);
    if (text) found.push({ id: nameId, platform, text });
  }
  const rank = (item: { id: number; platform: number }) =>
    (item.id === NAME_ID_TYPOGRAPHIC_FAMILY ? 0 : 2) + (item.platform === 3 ? 0 : 1);
  found.sort((left, right) => rank(left) - rank(right));
  return found[0]?.text ?? null;
}

function nameFromSfnt(file: Uint8Array, base: number): string | null {
  if (base + 12 > file.length) return null;
  const numTables = u16(file, base + 4);
  for (let index = 0; index < numTables; index += 1) {
    const record = base + 12 + index * 16;
    if (record + 16 > file.length) return null;
    if (tagAt(file, record) !== "name") continue;
    const offset = u32(file, record + 8);
    const length = u32(file, record + 12);
    if (offset + length > file.length) return null;
    return readNameTable(file.subarray(offset, offset + length));
  }
  return null;
}

function nameFromWoff(file: Uint8Array): string | null {
  if (tagAt(file, 0) !== "wOFF" || file.length < 44) return null;
  const numTables = u16(file, 12);
  for (let index = 0; index < numTables; index += 1) {
    const record = 44 + index * 20;
    if (record + 20 > file.length) return null;
    if (tagAt(file, record) !== "name") continue;
    const offset = u32(file, record + 4);
    const compressed = u32(file, record + 8);
    const original = u32(file, record + 12);
    if (compressed !== original || offset + original > file.length) return null;
    return readNameTable(file.subarray(offset, offset + original));
  }
  return null;
}

/** 读 OpenType / TrueType / TTC / 未压缩 WOFF 的字体族名。 */
export function readFontFamilyName(bytes: Uint8Array): string | null {
  const kind = tagAt(bytes, 0);
  if (kind === "ttcf") {
    if (bytes.length < 16) return null;
    return nameFromSfnt(bytes, u32(bytes, 12));
  }
  if (kind === "wOFF") return nameFromWoff(bytes);
  return nameFromSfnt(bytes, 0);
}

function fileStem(sourceName: string): string {
  const slash = Math.max(sourceName.lastIndexOf("/"), sourceName.lastIndexOf("\\"));
  const base = slash >= 0 ? sourceName.slice(slash + 1) : sourceName;
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim();
  return stem || base.trim();
}

/** 优先用字体内部的族名，否则用用户选中的文件名。 */
export function readFontDisplayName(bytes: Uint8Array, sourceName: string): string {
  const parsed = readFontFamilyName(bytes)?.slice(0, 80);
  if (parsed) return parsed;
  return fileStem(sourceName).slice(0, 80);
}

/** 一个字体家族只显示一个名字。多个字重里出现最多的族名胜出。 */
export function readFontFamilyLabel(
  faces: Array<{ bytes: Uint8Array; sourceName: string }>,
): string {
  const counts = new Map<string, number>();
  for (const face of faces) {
    const name = readFontFamilyName(face.bytes);
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [name, count] of counts) {
    if (count > bestCount) {
      best = name;
      bestCount = count;
    }
  }
  if (best) return best.slice(0, 80);
  return fileStem(faces[0]?.sourceName ?? "").slice(0, 80);
}

export interface ParsedFontFace {
  family: string | null;
  /** `400`，可变字体则是 `200 900` 这样的范围。 */
  weight: string;
  style: "normal" | "italic";
}

function readSfntTable(file: Uint8Array, base: number, wanted: string): Uint8Array | null {
  if (base + 12 > file.length) return null;
  const numTables = u16(file, base + 4);
  for (let index = 0; index < numTables; index += 1) {
    const record = base + 12 + index * 16;
    if (record + 16 > file.length) return null;
    if (tagAt(file, record) !== wanted) continue;
    const offset = u32(file, record + 8);
    const length = u32(file, record + 12);
    if (offset + length > file.length) return null;
    return file.subarray(offset, offset + length);
  }
  return null;
}

function readWoffTable(file: Uint8Array, wanted: string): Uint8Array | null {
  if (file.length < 44) return null;
  const numTables = u16(file, 12);
  for (let index = 0; index < numTables; index += 1) {
    const record = 44 + index * 20;
    if (record + 20 > file.length) return null;
    if (tagAt(file, record) !== wanted) continue;
    const offset = u32(file, record + 4);
    const compressed = u32(file, record + 8);
    const original = u32(file, record + 12);
    if (compressed !== original || offset + original > file.length) return null;
    return file.subarray(offset, offset + original);
  }
  return null;
}

function readTable(file: Uint8Array, wanted: string): Uint8Array | null {
  const kind = tagAt(file, 0);
  if (kind === "ttcf") {
    if (file.length < 16) return null;
    return readSfntTable(file, u32(file, 12), wanted);
  }
  if (kind === "wOFF") return readWoffTable(file, wanted);
  return readSfntTable(file, 0, wanted);
}

function fixed16(data: Uint8Array, offset: number): number {
  const raw = u32(data, offset);
  const signed = raw > 0x7fffffff ? raw - 0x100000000 : raw;
  return signed / 65536;
}

function clampWeight(value: number): number {
  if (!Number.isFinite(value)) return 400;
  return Math.min(1000, Math.max(1, Math.round(value)));
}

/** 可变字体用 wght 轴的范围，这样粗体不用再单独一个文件。 */
function variableWeight(file: Uint8Array): string | null {
  const table = readTable(file, "fvar");
  if (!table || table.length < 16) return null;
  const axisCount = u16(table, 8);
  const axisSize = u16(table, 10);
  const offset = u16(table, 4);
  if (axisSize < 20) return null;
  for (let index = 0; index < axisCount; index += 1) {
    const record = offset + index * axisSize;
    if (record + 16 > table.length) return null;
    if (tagAt(table, record) !== "wght") continue;
    const min = clampWeight(fixed16(table, record + 4));
    const max = clampWeight(fixed16(table, record + 12));
    return min === max ? String(min) : `${Math.min(min, max)} ${Math.max(min, max)}`;
  }
  return null;
}

function staticFace(file: Uint8Array): { weight: string; style: "normal" | "italic" } {
  const os2 = readTable(file, "OS/2");
  const weight = os2 && os2.length >= 6 ? clampWeight(u16(os2, 4)) : 400;
  const selection = os2 && os2.length >= 64 ? u16(os2, 62) : 0;
  const italic = (selection & 0x201) !== 0;
  return { weight: String(weight), style: italic ? "italic" : "normal" };
}

/** 一个字重文件对应一个 FontFace。可变字体的字重是一段范围。 */
export function parseFontFace(bytes: Uint8Array): ParsedFontFace {
  const family = readFontFamilyName(bytes);
  const variable = variableWeight(bytes);
  const face = staticFace(bytes);
  return {
    family,
    weight: variable ?? face.weight,
    style: face.style,
  };
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
