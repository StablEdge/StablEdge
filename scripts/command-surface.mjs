/**
 * command-policy.json `caller` 字段与宿主 guard 的一致性判定（check:structure 的
 * command-policy-caller-* / command-policy-surface-* 规则，Q324）。
 *
 * 为什么要两边对齐：`plugin/window/guard.rs` 的 `SURFACE_ONLY_COMMANDS` 才是运行期拦截点
 * （只放行 `main` / `workspace-*`），policy 的 `"caller": "surface"` 是登记册上的声明。
 * 只登记不拦截等于没拦；只拦截不登记则登记册失真，审查时看不出哪些命令是凭据入口。
 *
 * 口径（Q333 审查后收紧）：对「已注册的命令」两边必须相等。已注册 = 出现在命令注册表
 * （command_registry/）或 command-policy.json 里。
 *   1. policy 标了 caller=surface，guard 名单里没有 → 报错（运行期不拦截）；
 *   2. guard 名单里有、命令已注册，policy 没标 caller=surface → 报错（登记册漏标）；
 *   3. guard 名单里有、命令没注册：只有列在 `RESERVED_SURFACE_COMMANDS` 里的预留名放行，
 *      其余报错（防拼错：名字拼错时运行期守卫形同虚设）。
 * 预留名的命令一旦实现并注册，自动落入第 2 条，必须同时在 policy 标 caller=surface。
 *
 * 纯函数、无 IO，便于 `command-surface.test.mjs` 直接覆盖。
 */

/** policy 条目 `caller` 字段唯一合法取值。 */
export const CALLER_SURFACE = "surface";

/** guard.rs 里白名单常量的名字。 */
export const SURFACE_CONST_NAME = "SURFACE_ONLY_COMMANDS";

/**
 * guard 名单里允许暂未注册的预留名：给将来的凭据导入实现兜底，先在运行期拦住。
 * 只能在这里显式登记；guard 名单里出现不在此处、又没注册的名字，按拼错报错。
 */
export const RESERVED_SURFACE_COMMANDS = Object.freeze([
  "forge_import_prepare",
  "forge_import_confirm",
]);

export const RULE_CALLER_INVALID = "command-policy-invalid-caller";
export const RULE_SURFACE_NOT_IN_GUARD = "command-policy-surface-not-in-guard";
export const RULE_SURFACE_GUARD_NOT_FOUND = "command-policy-surface-guard-not-found";
export const RULE_SURFACE_CALLER_MISSING = "command-policy-surface-caller-missing";
export const RULE_SURFACE_GUARD_UNKNOWN = "command-policy-surface-guard-unknown";

const SURFACE_CONST_RE = new RegExp(
  String.raw`\bconst\s+${SURFACE_CONST_NAME}\s*:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\]\s*;`,
);

/**
 * 从 guard.rs 源码抽出 `SURFACE_ONLY_COMMANDS` 的字符串列表；找不到常量返回 null。
 * @param {string} rustSource
 * @returns {string[] | null}
 */
export function parseSurfaceOnlyCommands(rustSource) {
  const m = SURFACE_CONST_RE.exec(rustSource);
  if (!m) return null;
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return [...body.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/**
 * 判定 policy 的 caller 字段与 guard 名单。
 *
 * - 总是检查：caller 取值只能是 surface；caller=surface 的命令必须在 guard 名单里。
 * - 传入 `registered`（命令注册表里的命令名）时再检查反方向：guard 名单中已注册
 *   （注册表或 policy 里出现）的命令，policy 必须标 caller=surface；未注册的只放行
 *   `reserved` 里的预留名。check:structure 总是传入 `registered`，走完整的相等校验。
 *
 * @param {ReadonlyArray<{ name: string, caller?: unknown }>} commands policy.commands
 * @param {string} guardSource guard.rs 源码
 * @param {Iterable<string>} [registered] 命令注册表中的命令名；省略时只做单向（policy ⊆ guard）
 * @param {ReadonlyArray<string>} [reserved] 预留名，默认 `RESERVED_SURFACE_COMMANDS`
 * @returns {{ rule: string, message: string }[]}
 */
export function evaluateSurfacePolicy(
  commands,
  guardSource,
  registered,
  reserved = RESERVED_SURFACE_COMMANDS,
) {
  /** @type {{ rule: string, message: string }[]} */
  const problems = [];
  const guardList = parseSurfaceOnlyCommands(guardSource);
  if (guardList === null) {
    problems.push({
      rule: RULE_SURFACE_GUARD_NOT_FOUND,
      message: `plugin/window/guard.rs 中找不到 \`const ${SURFACE_CONST_NAME}: &[&str] = &[...];\`，caller=surface 一致性检查无法执行。`,
    });
  }
  const guardSet = new Set(guardList ?? []);
  /** @type {Set<string>} */
  const surfaceInPolicy = new Set();
  for (const entry of commands) {
    if (!("caller" in entry) || entry.caller === undefined) continue;
    if (entry.caller !== CALLER_SURFACE) {
      problems.push({
        rule: RULE_CALLER_INVALID,
        message: `命令 "${entry.name}" 的 caller 只能是 "${CALLER_SURFACE}"，实际 ${JSON.stringify(entry.caller)}。`,
      });
      continue;
    }
    surfaceInPolicy.add(entry.name);
    if (guardList !== null && !guardSet.has(entry.name)) {
      problems.push({
        rule: RULE_SURFACE_NOT_IN_GUARD,
        message: `命令 "${entry.name}" 在 command-policy.json 标了 caller=surface，但不在 guard.rs 的 ${SURFACE_CONST_NAME} 里；运行期不会拦截，两边要一起加。`,
      });
    }
  }
  if (guardList === null || registered === undefined) return problems;

  const registeredSet = new Set(registered);
  for (const entry of commands) registeredSet.add(entry.name);
  const reservedSet = new Set(reserved);
  for (const name of guardList) {
    if (registeredSet.has(name)) {
      if (!surfaceInPolicy.has(name)) {
        problems.push({
          rule: RULE_SURFACE_CALLER_MISSING,
          message: `命令 "${name}" 在 guard.rs 的 ${SURFACE_CONST_NAME} 里且已注册，但 command-policy.json 没有标 "caller": "${CALLER_SURFACE}"；两边要一起登记。`,
        });
      }
    } else if (!reservedSet.has(name)) {
      problems.push({
        rule: RULE_SURFACE_GUARD_UNKNOWN,
        message: `guard.rs 的 ${SURFACE_CONST_NAME} 里有 "${name}"，但命令注册表和 command-policy.json 都没有这条命令，也不在 command-surface.mjs 的 RESERVED_SURFACE_COMMANDS 预留名里；检查是否拼错。`,
      });
    }
  }
  return problems;
}
