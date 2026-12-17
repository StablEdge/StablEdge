/**
 * XLSX 公式求值引擎入口（跨表、数组语义、无缓存值兜底）。
 *
 * 许多生成器（如脚本产出的 xlsx）不写公式缓存值 <v>，Excel 打开时现算；
 * 这里用一个小型递归下降解释器在 inspect 阶段补算显示值，支持：
 * - 算术 / 幂 / 百分号 / 比较 / 字符串拼接（&），标量与数组（区间）自动广播；
 * - 单元格引用、区间（A2:B9）、整列（G:G），均可带工作表前缀（销售明细!G:G）；
 * - 聚合、条件聚合（COUNTIF(S)/SUMIF(S)/AVERAGEIF(S)/MAXIFS/MINIFS）、
 *   查找（VLOOKUP/HLOOKUP/INDEX/MATCH）、日期（DATE/YEAR/MONTH/DAY/TODAY，
 *   兼容序列号与文本日期）、数学与文本常用函数；
 * - 运行期错误按 Excel 语义产生 #N/A / #DIV/0! / #VALUE! / #NUM! 哨兵值，
 *   跨运算传播，可被 IFERROR/IFNA 捕获，最终显示为错误码文本。
 * 不支持的语法结构抛错并保持空值，不污染显示。
 *
 * 按职责拆分：值模型 xlsx-formula-values、词法与解析 xlsx-formula-parser、
 * 函数注册表 xlsx-formula-functions（聚合 / 查找 / 标量三个函数库）。
 */

import { Parser, tokenize } from "./xlsx-formula-parser.mjs";
import { dereference, firstScalar, formatScalar } from "./xlsx-formula-values.mjs";
import { translateFormula } from "./xlsx-ref-shift.mjs";

const MAX_EVAL_PASSES = 8;

/**
 * sheets: Array<{ name, values: Map<ref,string>, formulas: Map<ref,string>, maxRow }>
 *
 * 只补算 `values` 里没有值的公式；每轮全部重算直到收敛。不能“算出非空就锁定”：
 * 依赖后算单元格的公式（如 G6=F6/SUM(F6:F10)）在早期轮次会得到基于不完整数据的错值，
 * 必须允许后续轮次覆盖。
 */
export function evaluateWorkbookFormulas(sheets) {
  const byName = new Map(sheets.map((sheet) => [sheet.name, sheet]));
  const pending = [];
  for (const sheet of sheets) {
    for (const [ref, formula] of sheet.formulas) {
      if ((sheet.values.get(ref) ?? "") === "") pending.push({ sheet, ref, formula });
    }
  }
  for (let pass = 0; pass < MAX_EVAL_PASSES; pass += 1) {
    let changed = false;
    for (const item of pending) {
      const result = evaluateSheetFormula(item.formula, item.sheet, byName);
      if (result !== (item.sheet.values.get(item.ref) ?? "")) {
        item.sheet.values.set(item.ref, result);
        changed = true;
      }
    }
    if (!changed) break;
  }
}

/**
 * 条件格式 expression/cellIs 规则的相对引用平移：规则公式锚定在 sqref 左上角，
 * 应用到其它单元格时相对引用逐格偏移（$ 锁定的行/列不动），与 Excel 语义一致。共享公式展开、填充也用它。
 * 规则只在 xlsx-ref-shift.mjs：表名前缀（含引号、像地址的表名如 Q1!A1）、字符串、外部工作簿都不误平移，
 * 移出表格边界写成 #REF!。
 */
export function shiftFormulaRefs(formula, dRow, dCol) {
  return translateFormula(formula, dRow, dCol);
}

export function evaluateSheetFormula(formula, sheet, byName) {
  const outcome = tryEvaluateSheetFormula(formula, sheet, byName);
  return outcome.ok ? outcome.value : "";
}

/**
 * 同 evaluateSheetFormula，但把「算不了」和「算出来是空」分开：
 * 成功 `{ ok: true, value }`；不支持的语法 / 函数或取值时抛错 `{ ok: false, error }`（解析没走完时 error 为 null）。
 * 调用方据此显示不支持标记，或把取值层自己抛的控制信号（如需先加载别的表）再往外抛。
 */
export function tryEvaluateSheetFormula(formula, sheet, byName) {
  try {
    const tokens = tokenize(String(formula).replace(/^=/, ""));
    const parser = new Parser(tokens, sheet, byName);
    const value = parser.parseExpression();
    if (!parser.done()) return { ok: false, error: null };
    return { ok: true, value: formatScalar(firstScalar(dereference(value))) };
  } catch (error) {
    return { ok: false, error };
  }
}
