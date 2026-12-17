/**
 * query kind 登记清单（设计附录 A.1b）。每个 kind 一行 import，被 import 的文件在模块顶层调 registerQueryKind。
 * 各批只加自己的行，合并时两边都留：
 *   批 1：edge / stats / rangeText / media / filterValues / filterRows（可运行版起陆续加）
 *   批 3：find（xlsx-session-find.mjs）
 *   批 4：readRange
 * worker.mjs 启动时 import 本文件。
 */

// 批 1
import "./xlsx-session-query-edge.mjs";
import "./xlsx-session-query-filter.mjs"; // filterValues / filterRows（批 2 写，11-20 批 1 定）
import "./xlsx-session-query-media.mjs";
import "./xlsx-session-query-range-text.mjs";
import "./xlsx-session-query-sheets.mjs";
// --- 批 3 ---
import "./xlsx-session-find.mjs";
import "./xlsx-session-query-stats.mjs"; // stats（原批 1 的 kind，未登记；0.4.5.x 状态栏用，批 3 补）
// 批 4
import "./xlsx-read-range.mjs";

export {};
