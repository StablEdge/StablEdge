/**
 * GUI 壳协议真相源的两类检查（纯函数，不读文件）：
 *
 * 1. 自身：schema 只用允许的关键字，`$ref` 指得到；每个方法、事件、帧至少一组例子，例子都过 schema。
 * 2. 对代码：方法、事件、错误码在宿主 `protocol*.rs` 的常量里；帧类型在 `tui/src/protocol.rs` 的 `mod frames` 里；
 *    宿主的 `PROTOCOL_VERSION` 主版本相同且不低于 `since_protocol_version`；宿主源码里声明了能力串；
 *    转发器常量文件里的错误码、事件名、退出码和真相源一一对应（两边都不许多）；
 *    附件上限和宿主 `limits.constants_file` 里的常量值相同，超限错误码在核心集错误码里。
 */

import { unsupportedKeywords, validate } from "./validate.mjs";

const STRING_CONST =
  /^\s*pub(?:\([^)]*\))?\s+const\s+([A-Z0-9_]+)\s*:\s*&(?:'static\s+)?str\s*=\s*"([^"]*)"\s*;/gm;
const INT_CONST =
  /^\s*pub(?:\([^)]*\))?\s+const\s+([A-Z0-9_]+)\s*:\s*(?:i32|u8|u32|i64)\s*=\s*(-?\d+)\s*;/gm;
const NUMBER_CONST = /^\s*pub(?:\([^)]*\))?\s+const\s+([A-Z0-9_]+)\s*:\s*\w+\s*=\s*([0-9_]+)\s*;/gm;
const LIMIT_KEYS = ["max_images_per_turn", "max_image_bytes"];
const EXIT_PREFIX = "EXIT_";
const FORWARDER_CODE_PREFIX = "APP_SERVER_";

/** `"1.8.0"` → `[1, 8, 0]`；格式不对抛错。 */
export function parseVersion(text) {
  const hit = /^(\d+)\.(\d+)\.(\d+)$/.exec(text ?? "");
  if (!hit) throw new Error(`版本号格式不对：${text}`);
  return hit.slice(1).map(Number);
}

function compareVersions(left, right) {
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/** 转发器常量文件里的字符串常量和整数常量：`{strings: Map, ints: Map}`（常量名 → 值）。 */
export function forwarderConsts(text) {
  const strings = new Map([...text.matchAll(STRING_CONST)].map((hit) => [hit[1], hit[2]]));
  const ints = new Map([...text.matchAll(INT_CONST)].map((hit) => [hit[1], Number(hit[2])]));
  return { strings, ints };
}

/** Rust 文件里的整数常量（允许 `20_971_520` 这种下划线写法）：常量名 → 数值。 */
export function numberConsts(text) {
  return new Map(
    [...text.matchAll(NUMBER_CONST)].map((hit) => [hit[1], Number(hit[2].replace(/_/g, ""))]),
  );
}

/** 按键路径（数组）取值；中途断了返回 undefined。 */
function pick(root, keys) {
  return keys.reduce((node, key) => (node == null ? undefined : node[key]), root);
}

function checkLimits(source) {
  const errors = [];
  for (const key of LIMIT_KEYS) {
    const limit = source.limits?.[key];
    if (!limit || !Number.isInteger(limit.value) || limit.value <= 0) {
      errors.push(`limits.${key}：要有正整数 value`);
      continue;
    }
    if (limit.schema_path && pick(source, limit.schema_path) !== limit.value) {
      errors.push(`limits.${key}：${limit.schema_path.join(" / ")} 应为 ${limit.value}`);
    }
    if (!source.codes.includes(limit.code)) {
      errors.push(`limits.${key}：超限错误码 ${limit.code} 不在 codes 里`);
    }
  }
  return errors;
}

/** 真相源里所有「schema + 例子」：`[{where, schema, examples}]`。 */
export function schemaEntries(source) {
  const entries = [];
  for (const [name, method] of Object.entries(source.methods)) {
    const examples = method.examples ?? [];
    entries.push({
      where: `methods.${name}.params`,
      schema: method.params,
      examples: examples.map((example) => example.params),
    });
    entries.push({
      where: `methods.${name}.result`,
      schema: method.result,
      examples: examples.map((example) => example.result),
    });
  }
  const dataGroups = [
    ["events", source.events],
    ["frames", source.frames],
    ["forwarder.events", source.forwarder.events],
  ];
  for (const [group, items] of dataGroups) {
    for (const [name, item] of Object.entries(items)) {
      entries.push({
        where: `${group}.${name}.data`,
        schema: item.data,
        examples: item.examples ?? [],
      });
    }
  }
  return entries;
}

/** 第 1 类检查：返回错误清单。 */
export function checkSource(source) {
  const defs = source.$defs;
  const errors = [];
  for (const [name, schema] of Object.entries(defs)) {
    errors.push(...unsupportedKeywords(schema, defs, `$defs.${name}`));
  }
  for (const { where, schema, examples } of schemaEntries(source)) {
    const bad = unsupportedKeywords(schema, defs, where);
    errors.push(...bad);
    if (examples.length === 0) errors.push(`${where}：至少要一组例子`);
    if (bad.length > 0) continue;
    examples.forEach((example, index) => {
      if (example === undefined) {
        errors.push(`${where}：第 ${index + 1} 组例子缺这一项`);
        return;
      }
      errors.push(...validate(schema, example, defs, `${where} 例 ${index + 1}`));
    });
  }
  for (const [name, code] of Object.entries(source.forwarder.codes)) {
    if (!(code.exit in source.forwarder.exit_codes)) {
      errors.push(`forwarder.codes.${name}.exit：${code.exit} 不在 exit_codes 里`);
    }
  }
  errors.push(...checkLimits(source));
  return errors;
}

function missingFrom(names, known, what) {
  return names.filter((name) => !known.has(name)).map((name) => `${what} ${name} 在代码里找不到`);
}

function checkForwarder(source, text, file) {
  if (text === null) return [`找不到转发器常量文件 ${file}`];
  const { strings, ints } = forwarderConsts(text);
  const errors = [];
  const named = [
    ...Object.entries(source.forwarder.events).map(([value, item]) => [item.const, value]),
    ...Object.entries(source.forwarder.codes).map(([value, item]) => [item.const, value]),
  ];
  for (const [constName, value] of named) {
    if (strings.get(constName) !== value) {
      const actual = JSON.stringify(strings.get(constName));
      errors.push(`${file}：${constName} 应为 "${value}"，实际 ${actual}`);
    }
  }
  for (const [constName, { value }] of Object.entries(source.forwarder.exit_codes)) {
    if (ints.get(constName) !== value) {
      errors.push(`${file}：${constName} 应为 ${value}，实际 ${ints.get(constName)}`);
    }
  }
  const declared = new Set(named.map(([constName]) => constName));
  for (const [constName, value] of strings) {
    if (value.startsWith(FORWARDER_CODE_PREFIX) && !declared.has(constName)) {
      errors.push(`${file}：错误码 ${value} 没写进真相源 forwarder.codes`);
    }
  }
  for (const constName of ints.keys()) {
    if (constName.startsWith(EXIT_PREFIX) && !(constName in source.forwarder.exit_codes)) {
      errors.push(`${file}：退出码 ${constName} 没写进真相源 forwarder.exit_codes`);
    }
  }
  return errors;
}

function checkLimitConsts(source, text) {
  const file = source.limits.constants_file;
  if (text === null) return [`找不到附件上限常量文件 ${file}`];
  const values = numberConsts(text);
  return LIMIT_KEYS.map((key) => source.limits[key])
    .filter((limit) => values.get(limit.const) !== limit.value)
    .map((limit) => {
      const actual = values.get(limit.const);
      return `${file}：${limit.const} 应为 ${limit.value}，实际 ${actual}`;
    });
}

/**
 * 第 2 类检查。`facts`：`{methods, events, codes, frames}`（线上名的 Set）、`protocolVersion`、
 * `capabilityDeclared`（宿主源码里有没有能力串字面量）、`forwarderText`（转发器常量文件内容，没有为 null）、
 * `limitsText`（附件上限常量文件内容，没有为 null）。
 */
export function checkAgainstCode(source, facts) {
  const errors = [
    ...missingFrom(Object.keys(source.methods), facts.methods, "方法"),
    ...missingFrom(Object.keys(source.events), facts.events, "事件"),
    ...missingFrom(Object.keys(source.frames), facts.frames, "帧类型"),
    ...missingFrom(source.codes, facts.codes, "错误码"),
  ];
  try {
    const since = parseVersion(source.since_protocol_version);
    const host = parseVersion(facts.protocolVersion);
    if (host[0] !== since[0] || compareVersions(host, since) < 0) {
      errors.push(
        `宿主 PROTOCOL_VERSION ${facts.protocolVersion} 与 since_protocol_version ${source.since_protocol_version} 不兼容（主版本要相同，且不低于它）`,
      );
    }
  } catch (failure) {
    errors.push(failure.message);
  }
  if (!facts.capabilityDeclared) errors.push(`宿主源码里没有声明能力串 "${source.capability}"`);
  errors.push(...checkForwarder(source, facts.forwarderText, source.forwarder.constants_file));
  errors.push(...checkLimitConsts(source, facts.limitsText));
  return errors;
}
