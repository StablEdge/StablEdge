/**
 * 数字格式（Excel Canvas 会话的 encodeCell 用）：数值 + 格式代码 → 显示文本。
 * 口径沿用旧编辑器前端的 formatCellDisplay（千分位 / 小数位 / 百分比 / 日期时间），另补：
 * 正负分段（`正;负` 的第二段）、引号里的字面文字、`@` 文本格式、科学计数。认不出的格式原样给数值。
 */

const EXCEL_EPOCH_OFFSET_DAYS = 25569;
const MS_PER_DAY = 86400000;
const PERCENT_SCALE = 100;
const MAX_FRACTION_DIGITS = 20;
const DATE_TOKEN_RE = /[ymdhs]/i;

/** 去掉颜色 / 条件 `[...]`、引号字面量、转义和占位，只留判断类型用的骨架。 */
function skeleton(section) {
  return section.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/_.|\*./g, "");
}

/** 引号里的字面文字和反斜杠转义的字符，按出现位置拼在数字前后。 */
function literals(section) {
  const head = section.match(/^((?:"[^"]*"|\\.|[^0#?.,%Ee@"\\])*)/)?.[1] ?? "";
  const tail = section.match(/((?:"[^"]*"|\\.|[^0#?.,%Ee"\\])*)$/)?.[1] ?? "";
  const clean = (text) => text.replace(/\[[^\]]*\]/g, "").replace(/"([^"]*)"/g, "$1").replace(/\\(.)/g, "$1").replace(/_.|\*./g, "");
  return { prefix: clean(head), suffix: clean(tail) };
}

/** 格式代码按 `;` 分段，引号里的分号不算。 */
function sections(code) {
  const out = [];
  let current = "";
  let quoted = false;
  for (const ch of code) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  out.push(current);
  return out;
}

/** 是不是日期 / 时间格式（数值按序列号换成日期显示，块里 t = "d"）。 */
export function isDateFormat(code) {
  if (!code) return false;
  return DATE_TOKEN_RE.test(skeleton(sections(code)[0] ?? ""));
}

function formatPlain(num, section) {
  const bare = skeleton(section);
  if (!/[0#?]/.test(bare)) return null;
  const { prefix, suffix } = literals(section);
  const percent = bare.includes("%");
  const scaled = percent ? num * PERCENT_SCALE : num;
  const decimals = Math.min(MAX_FRACTION_DIGITS, bare.match(/[0#?]\.([0#?]+)/)?.[1]?.length ?? 0);
  if (/E[+-]/i.test(bare)) return `${prefix}${scaled.toExponential(decimals).toUpperCase().replace(/E([+-])(\d)$/, "E$10$2")}${suffix}`;
  const text = scaled.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: /[#0?],[#0?]/.test(bare),
  });
  return `${prefix}${text}${percent ? "%" : ""}${suffix}`;
}

function pad(n, width) {
  return String(n).padStart(width, "0");
}

/** Excel 日期序列号 → 按格式代码渲染；`m` 跟在小时后或后接秒时是分钟，否则是月份。 */
export function formatDateSerial(serial, code) {
  const format = skeleton(sections(code)[0] ?? "").replace(/AM\/PM|A\/P/gi, "");
  if (serial < 0) return null;
  const date = new Date(Math.round((serial - EXCEL_EPOCH_OFFSET_DAYS) * MS_PER_DAY));
  if (Number.isNaN(date.getTime())) return null;
  let out = "";
  let afterHour = false;
  for (let i = 0; i < format.length; i += 1) {
    const ch = format[i].toLowerCase();
    if (!/[ymdhs]/.test(ch)) {
      out += format[i];
      continue;
    }
    let run = 1;
    while (i + run < format.length && format[i + run].toLowerCase() === ch) run += 1;
    if (ch === "y") out += run <= 2 ? pad(date.getUTCFullYear() % 100, 2) : String(date.getUTCFullYear());
    else if (ch === "d") out += pad(date.getUTCDate(), Math.min(run, 2));
    else if (ch === "h") {
      out += pad(date.getUTCHours(), Math.min(run, 2));
      afterHour = true;
    } else if (ch === "s") out += pad(date.getUTCSeconds(), Math.min(run, 2));
    else {
      const nextToken = format.slice(i + run).match(/[a-z]/i)?.[0]?.toLowerCase();
      out += afterHour || nextToken === "s" ? pad(date.getUTCMinutes(), Math.min(run, 2)) : pad(date.getUTCMonth() + 1, Math.min(run, 2));
    }
    i += run - 1;
  }
  return out;
}

/**
 * 数值按格式代码显示。code 为空 / General 时返回 null（调用方用原文）。
 * @returns {string | null}
 */
export function formatNumber(num, code) {
  if (!code || /^general$/i.test(code.trim()) || !Number.isFinite(num)) return null;
  if (isDateFormat(code)) return formatDateSerial(num, code);
  const parts = sections(code);
  if (num < 0 && parts.length > 1 && parts[1] !== "") return formatPlain(-num, parts[1]);
  if (num === 0 && parts.length > 2 && parts[2] !== "") return formatPlain(0, parts[2]);
  return formatPlain(num, parts[0]);
}
