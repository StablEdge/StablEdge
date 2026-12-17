/**
 * GUI 壳协议 schema 的小校验器（不引第三方库）。
 *
 * 真相源 `docs/app-shell/app-shell-v1.source.json` 只许用 {@link ALLOWED_KEYWORDS} 里的关键字（`maxItems` 给附件张数上限）；`$ref` 只指向
 * 本文档的 `#/$defs/<名>`。对象里没写进 `properties` 的字段一律放行：协议承诺双方都忽略不认识的字段。
 */

export const ALLOWED_KEYWORDS = new Set([
  "type",
  "required",
  "properties",
  "items",
  "maxItems",
  "enum",
  "oneOf",
  "$ref",
  "description",
]);

export const REF_PREFIX = "#/$defs/";

/** JSON 值的类型名；整数单独叫 `integer`（`number` 也接受整数）。 */
export function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

function typeMatches(expected, value) {
  const actual = typeOf(value);
  return expected === actual || (expected === "number" && actual === "integer");
}

/** `#/$defs/<名>` → 定义；格式不对或找不到就抛错。 */
export function resolveRef(defs, ref) {
  if (!ref.startsWith(REF_PREFIX)) {
    throw new Error(`只支持 ${REF_PREFIX} 开头的 $ref：${ref}`);
  }
  const target = defs[ref.slice(REF_PREFIX.length)];
  if (!target) {
    throw new Error(`$ref 指向不存在的定义：${ref}`);
  }
  return target;
}

/** 校验 `value`；返回错误清单，空数组表示通过。`where` 是错误里报的位置。 */
export function validate(schema, value, defs, where = "$") {
  if (schema.$ref) return validate(resolveRef(defs, schema.$ref), value, defs, where);
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(type, value))) {
      return [`${where}：应为 ${types.join(" | ")}，实际是 ${typeOf(value)}`];
    }
  }
  const errors = [];
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${where}：${JSON.stringify(value)} 不在 ${schema.enum.join(" / ")} 里`);
  }
  if (schema.oneOf) {
    const passes = (branch) => validate(branch, value, defs, where).length === 0;
    const hits = schema.oneOf.filter(passes).length;
    if (hits !== 1) errors.push(`${where}：oneOf 应恰好命中 1 支，实际 ${hits} 支`);
  }
  if (typeOf(value) === "object") {
    for (const key of schema.required ?? []) {
      if (!(key in value)) errors.push(`${where}：缺少 ${key}`);
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (key in value) errors.push(...validate(sub, value[key], defs, `${where}.${key}`));
    }
  }
  if (typeOf(value) === "array" && value.length > (schema.maxItems ?? Infinity)) {
    errors.push(`${where}：最多 ${schema.maxItems} 项，实际 ${value.length} 项`);
  }
  if (typeOf(value) === "array" && schema.items) {
    value.forEach((item, index) => {
      errors.push(...validate(schema.items, item, defs, `${where}[${index}]`));
    });
  }
  return errors;
}

/** 用了 {@link ALLOWED_KEYWORDS} 以外关键字的位置；`$ref` 指不到的也算。 */
export function unsupportedKeywords(schema, defs, where = "$") {
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    return [`${where}：不是 schema 对象`];
  }
  const found = [];
  for (const [key, sub] of Object.entries(schema)) {
    if (!ALLOWED_KEYWORDS.has(key)) {
      found.push(`${where}.${key}：不支持的关键字`);
    } else if (key === "$ref") {
      try {
        resolveRef(defs, sub);
      } catch (failure) {
        found.push(`${where}：${failure.message}`);
      }
    } else if (key === "properties") {
      for (const [name, prop] of Object.entries(sub)) {
        found.push(...unsupportedKeywords(prop, defs, `${where}.properties.${name}`));
      }
    } else if (key === "items") {
      found.push(...unsupportedKeywords(sub, defs, `${where}.items`));
    } else if (key === "oneOf") {
      sub.forEach((branch, index) => {
        found.push(...unsupportedKeywords(branch, defs, `${where}.oneOf[${index}]`));
      });
    }
  }
  return found;
}
