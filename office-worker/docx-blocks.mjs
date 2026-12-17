/**
 * 嵌套内容的块解析：文本框（w:txbxContent）里的段落与表格，按文档顺序。
 * id = `${idPrefix}p<n>` / `${idPrefix}tbl<n>`，不与正文 p<n> / tbl<n> 冲突；
 * 不登记批注修订（review 为 null：嵌套内容不进修订列表、不可编辑），编号计数器与正文分开。
 * parseParagraph / parseTable 通过 opts.nested 拿到本解析器，模块之间不互相 import（避免循环依赖）。
 * features.pageFields：经它解析的段落（含单元格、文本框里的）把页码域标到 run 上（docx-page-fields.mjs）；
 * 正文与页眉 / 页脚部件的解析器都带（WPS 两处都按所在页重算），run 的 text 不变。
 * features.styleRefId：STYLEREF 的样式名解析器（docx-style-refs.mjs styleRefResolver）。
 */
import { scanBlocks } from "./docx-nested.mjs";
import { parseParagraph } from "./docx-paragraph.mjs";
import { parseTable } from "./docx-table.mjs";

export function createNestedParser(styles, theme, numbering, counters = new Map(), features = {}) {
  const nested = {
    pageFields: features.pageFields === true,
    // STYLEREF 的样式名 → 样式 id（docx-style-refs.mjs）；没有时 STYLEREF 不标。
    styleRefId: features.styleRefId ?? null,
    parseBlocks(xml, { idPrefix, absStart = 0, blockId }) {
      let paragraphIndex = 0;
      let tableIndex = 0;
      return scanBlocks(xml).map((block) => {
        const at = absStart + block.index;
        if (block.tag === "tbl") {
          const opts = { idPrefix, absStart: at, numbering, cellNumberingCounters: counters, nested };
          return parseTable(block.xml, tableIndex++, styles, theme, opts);
        }
        const id = `${idPrefix}p${paragraphIndex}`;
        const opts = { id, blockId: blockId ?? id, absStart: at, nested };
        return parseParagraph(block.xml, paragraphIndex++, styles, theme, numbering, counters, opts);
      });
    },
  };
  return nested;
}
