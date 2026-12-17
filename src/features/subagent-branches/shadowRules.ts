import { SHADOW_RULE_MAX_CHARS, SHADOW_RULES_MAX } from "./constants";

/** 每行一条 gitignore 规则：去首尾空白、空行与重复，超长的丢掉（sidecar 会再规整一次）。 */
export function parseShadowRules(text: string): string[] {
  const rules: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const rule = line.trim();
    if (rule && rule.length <= SHADOW_RULE_MAX_CHARS && !rules.includes(rule)) rules.push(rule);
  }
  return rules.slice(0, SHADOW_RULES_MAX);
}
