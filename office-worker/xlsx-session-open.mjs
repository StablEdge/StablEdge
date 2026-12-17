/**
 * 打开会话（设计附录 A.1 的 xlsx.session.open、A.1b 的 openSessionForPath）：只解析 zip 目录、workbook、
 * 关系、styles、theme，不碰工作表数据；共享串和表 XML 用到时才读。
 * 原地换底稿（rebase）：批 2 保存成功后带 sessionId 重开，id 和 rev 不变，丢掉所有表 source、行索引、
 * 解析缓存和部件覆盖，再调 onRebase 挂点。
 */

import { createHash } from "node:crypto";
import fs from "node:fs";

import { createSessionRecord, dropAllSheetSources } from "./xlsx-session-core.mjs";
import { sessionHooks } from "./xlsx-session-hooks.mjs";
import { sheetList } from "./xlsx-session-sheet-list.mjs";
import { parseStylesXml, parseThemeMinorFont } from "./xlsx-styles-read.mjs";
import { WORKBOOK_PATH, WORKBOOK_RELS_PATH } from "./xlsx-xml.mjs";
import { openZip } from "./zip-read.mjs";

const STYLES_PATH = "xl/styles.xml";
const THEME_PATH = "xl/theme/theme1.xml";
const HASH_CHUNK_BYTES = 1024 * 1024;
/** 文件没写字体时的默认字体（Excel 新建工作簿的正文字体）。 */
const FALLBACK_FONT_FAMILY = "Calibri";
const FALLBACK_FONT_SIZE_PT = 11;

/** XlsxCellStyle 的全部字段；文件里缺的给 null，Rust 侧不用猜缺省。 */
const EMPTY_STYLE = Object.freeze({
  numberFormat: null,
  wrapText: null,
  horizontalAlign: null,
  verticalAlign: null,
  bold: null,
  italic: null,
  underline: null,
  strike: null,
  fontFamily: null,
  fontSize: null,
  color: null,
  backgroundColor: null,
  border: null,
});

/** 整份文件的 SHA-256（小写十六进制），口径同批 2 保存时的 base_hash。 */
async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(path, { highWaterMark: HASH_CHUNK_BYTES })) hash.update(chunk);
  return hash.digest("hex");
}

function partText(zip, name) {
  return zip.entries.has(name) ? zip.read(name).toString("utf8") : "";
}

/** 读工作簿级的东西：sheets、styles、dxfs、默认字体。 */
function readWorkbookParts(zip) {
  const workbookXml = partText(zip, WORKBOOK_PATH);
  if (!workbookXml) throw new Error("workbook.xml not found");
  const sheets = sheetList(workbookXml, partText(zip, WORKBOOK_RELS_PATH));
  const parsed = parseStylesXml(partText(zip, STYLES_PATH));
  const styles = (parsed.xfs.length ? parsed.xfs : [{}]).map((style) => ({ ...EMPTY_STYLE, ...style }));
  const theme = parseThemeMinorFont(partText(zip, THEME_PATH));
  const baseFont = parsed.fonts[0] ?? {};
  const defaultFont = {
    family: baseFont.fontFamily ?? theme.latin ?? FALLBACK_FONT_FAMILY,
    sizePt: baseFont.fontSize ?? FALLBACK_FONT_SIZE_PT,
  };
  return { sheets, styles, dxfs: parsed.dxfs, defaultFont };
}

/** 打开文件：哈希、目录、工作簿级部件。失败时关掉已开的 zip。 */
async function loadFile(path) {
  const [fileHash, stat] = await Promise.all([hashFile(path), fs.promises.stat(path)]);
  const zip = openZip(path);
  try {
    const book = readWorkbookParts(zip);
    const meta = { byteSize: stat.size, modifiedMs: Number.isFinite(stat.mtimeMs) ? Math.floor(stat.mtimeMs) : null, dxfs: book.dxfs, defaultFont: book.defaultFont };
    return { fileHash, zip, sheets: book.sheets, styles: book.styles, meta };
  } catch (error) {
    zip.close();
    throw error;
  }
}

/**
 * 不经前端开一个临时会话（Agent read_content、按路径保存用）。不进会话表；
 * 调用方必须 try { … } finally { closeSession(s) }。
 */
export async function openSessionForPath(path, { tmpDir } = {}) {
  const loaded = await loadFile(path);
  return createSessionRecord({ path, tmpDir, ...loaded });
}

/** 原地换底稿：id、rev、登记状态不变，其余按新文件重来。 */
export async function rebaseSession(session, path, { tmpDir } = {}) {
  const loaded = await loadFile(path);
  dropAllSheetSources(session);
  session.zip?.close();
  Object.assign(session, { path, tmpDir: tmpDir ?? session.tmpDir, ...loaded, sentStyleCount: loaded.styles.length });
  // sheets 已经由上面的赋值换成新文件的清单（存取器顺带清掉 sheetsStale）
  session.parts.clear();
  session.derived.styles = null;
  session.derived.sharedStrings = null;
  session.derived.rowIndex.clear();
  session.derived.blocks.clear();
  session.derived.objects.clear();
  sessionHooks.onRebase(session);
  return session;
}
