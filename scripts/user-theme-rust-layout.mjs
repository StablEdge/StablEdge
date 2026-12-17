/**
 * 按 rustfmt 默认规则排 `pub static NAME: &[&[&str]] = …;`，让 user-theme codegen 直接写出
 * rustfmt 之后的形态（不依赖 cargo fmt 再改写，check:codegen 也就不会因格式漂移）。
 *
 * 用到的 rustfmt 默认值：max_width 100、array_width 60（数组内容一行放得下才横排）、
 * short_array_element_width_threshold 10（元素全都这么短时竖排会改成混排）。
 * 只覆盖这一种形状；模板没覆盖的情况（需要混排、静态名长到要在类型前换行）直接报错，
 * 不去猜 rustfmt 的输出。规则是拿 rustfmt 1.8.0（edition 2021）对随机分组逐条对照定下的。
 */

const MAX_WIDTH = 100;
const ARRAY_WIDTH = 60;
const SHORT_ELEMENT_WIDTH = 10;
const MAX_HEAD_WIDTH = 80;
const INDENT = "    ";

const quote = (name) => `"${name}"`;
const inline = (items) => `&[${items.join(", ")}]`;
const contentWidth = (items) =>
  items.reduce((sum, item) => sum + item.length, 0) + Math.max(0, items.length - 1) * 2;

/**
 * 一组字符串横排时的写法；内容超过 array_width 返回 null。
 * 只有一个元素的数组不受 array_width 限制（rustfmt 只看整行是否超 max_width，由调用方判断）。
 */
function inlineGroup(names) {
  const items = names.map(quote);
  return items.length === 1 || contentWidth(items) <= ARRAY_WIDTH ? inline(items) : null;
}

/** 竖排一组字符串：元素逐行，缩进比外层多一档。 */
function verticalGroup(names, indent) {
  const items = names.map(quote);
  if (items.every((item) => item.length <= SHORT_ELEMENT_WIDTH)) {
    fail(`单调组 ${names.join(", ")} 的名字都太短（rustfmt 会混排）`);
  }
  return [`&[`, ...items.map((item) => `${indent}${INDENT}${item},`), `${indent}]`].join("\n");
}

export function renderRustStrGroups(name, groups) {
  const head = `pub static ${name}: &[&[&str]] =`;
  // 再长 rustfmt 会改在类型前换行，模板没覆盖。
  if (head.length > MAX_HEAD_WIDTH) fail(`静态名 ${name} 太长`);
  if (groups.length === 0) return `${head} &[];`;
  const inlined = groups.map(inlineGroup);
  // 只有一个组时 rustfmt 让它“溢出”到外层括号里，外层不再受 array_width 限制。
  const allInline = inlined.every((group) => group !== null);
  if (allInline && (groups.length === 1 || contentWidth(inlined) <= ARRAY_WIDTH)) {
    const expr = inline(inlined);
    if (head.length + 1 + expr.length + 1 <= MAX_WIDTH) return `${head} ${expr};`;
    // 换到下一行时 rustfmt 给表达式留的宽度比整行少 2 列（实测 98 列能放、99 列就改竖排）。
    if (INDENT.length + expr.length + 1 <= MAX_WIDTH - 2) return `${head}\n${INDENT}${expr};`;
  }
  if (groups.length === 1) {
    // 只有一个组且整体一行放不下：rustfmt 把它竖排并到外层括号上（`&[&[` … `]];`）。
    return `${head} &[${verticalGroup(groups[0], "")}];`;
  }
  const rows = groups.map((group, index) => {
    const one = inlined[index];
    if (one !== null && INDENT.length + one.length + 1 <= MAX_WIDTH) return `${INDENT}${one},`;
    return `${INDENT}${verticalGroup(group, INDENT)},`;
  });
  return [`${head} &[`, ...rows, `];`].join("\n");
}

function fail(what) {
  throw new Error(`[user-theme-codegen] ${what}，Rust 排版模板未覆盖`);
}
