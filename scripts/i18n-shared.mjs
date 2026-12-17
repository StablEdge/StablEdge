/**
 * i18n 门禁共享的纯逻辑：占位符正则与多重集比较、key 作用域匹配。
 * check-i18n-placeholders（经 i18n-locale-io）与 check-i18n-forbidden 共用；不做任何网络或文件写入，
 * 便于 vitest 直接覆盖。语言包全部手写，约定见 docs/i18n-手写语言包约定.md。
 */

/**
 * `{{x}}`、`{x}`、`<0>` / `</0>` / `<0/>`、`%s` / `%d` / `%1$s`。check-i18n-placeholders 只用这一个常量。
 *
 * 单花括号分支只认标识符（`{query}`、`{user.name}`）：i18next 用默认插值前后缀 `{{` / `}}`
 * （src/i18n/index.ts 只设了 escapeValue），单花括号不是 i18next 插值；但 settings 的
 * agent.webResearch.customTemplate.desc 让用户在 URL 模板里写字面量 `{query}`，译文必须原样保留，
 * 所以分支要留。`{ "mcpServers": … }` 这类 JSON 示例含空格 / 引号 / 冒号，不算占位符，
 * 否则 zh-CN 把示例里的 name 本地化后会误报。
 */
export const PLACEHOLDER_RE = /\{\{[^}]+\}\}|\{[A-Za-z_][\w.]*\}|<\/?\d+\s*\/?>|%(?:\d+\$)?[sd]/g;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(pattern) {
  return new RegExp(`^${pattern.split("*").map(escapeRegExp).join(".*")}$`);
}

/** 作用域模式既可写裸 key（`channel.*`），也可带命名空间（`kb:channel.*`）；空模式表视为全量。 */
export function keyInScope(ns, key, patterns) {
  if (!patterns || patterns.length === 0) return true;
  const full = `${ns}:${key}`;
  return patterns.some((p) => globToRegExp(p).test(p.includes(":") ? full : key));
}

export function extractPlaceholders(text) {
  return (text.match(PLACEHOLDER_RE) ?? []).slice().sort();
}

/** 按多重集比较两段文本的占位符：missing 是 base 有、text 少的，extra 是 text 多出的。 */
export function placeholderDiff(base, text) {
  const remaining = extractPlaceholders(text);
  const missing = [];
  for (const ph of extractPlaceholders(base)) {
    const at = remaining.indexOf(ph);
    if (at === -1) missing.push(ph);
    else remaining.splice(at, 1);
  }
  return { missing, extra: remaining };
}
