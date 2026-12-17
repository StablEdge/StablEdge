/**
 * Excel Canvas 会话共用常量（设计附录 A.1，归批 1）。各批 import 这里，不自写同名常量。
 * 块号 0 基：br = floor(r / BLOCK_ROWS)，bc = floor(c / BLOCK_COLS)；r、c 是整表 0 基坐标。
 * 前端 `src/features/office-xlsx/data/blockKeys.ts` 同值；Rust `xlsx_session.rs` 的
 * `XLSX_SESSION_MAX_BLOCKS_PER_READ` 与 MAX_BLOCKS_PER_READ 同值。
 */

/** 一块的行数。 */
export const BLOCK_ROWS = 200;
/** 一块的列数。 */
export const BLOCK_COLS = 64;
/** 一次 readBlocks 最多取的块数。 */
export const MAX_BLOCKS_PER_READ = 8;
/**
 * 单张表 XML 解压后放进内存的上限：超过就落盘（resolveSheetSource 经 zip.readStream 交批 4 的
 * spillSheetSource，A.8「11-19 15:4x」），不再直接报错；落盘也放不下才报 OFFICE_XLSX_TOO_LARGE。
 */
export const SHEET_XML_MAX_BYTES = 1024 * 1024 * 1024;
/** 会话 id 前缀；id 只含字母数字、下划线和连字符（批 4 spill 文件名依赖这条）。 */
export const SESSION_ID_PREFIX = "xs-";
/** 打开时会话的 rev 恒为 0（A.1）。 */
export const SESSION_INITIAL_REV = 0;
