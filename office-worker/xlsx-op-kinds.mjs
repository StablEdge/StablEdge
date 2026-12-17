/**
 * xlsx op 处理器登记清单（附录 A.7）：每个处理器文件一行 import，import 时自己登记。
 * 各批只加自己的行，按批分段，合并时两边都留。用到注册表的地方 import 本文件，保证全部已登记。
 */

// --- 批 2 ---
import "./xlsx-op-cells.mjs";
import "./xlsx-op-sheets.mjs";

// --- 批 3 ---
import "./xlsx-op-tools.mjs";

// --- 批 4 ---
import "./xlsx-op-move.mjs";
import "./xlsx-op-object.mjs";
import "./xlsx-op-fill.mjs";
import "./xlsx-op-image.mjs"; // 媒体是二进制：要和批 2 的「XlsxParts 写入保留 Buffer」一起合
