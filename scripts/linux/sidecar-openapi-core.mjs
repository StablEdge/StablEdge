/**
 * 辅助程序的 OpenAPI 在两套依赖下导出来对不对得上（纯逻辑，不读盘、不起进程；执行在 sidecar-openapi-drift.mjs）。
 *
 * 为什么要有：前端的 src/generated/sidecar.ts 是对着官方版那套依赖（sidecarConstraints 的官方版那份，门禁用的也是它）
 * 生成的。Me 的辅助程序按自己的约束清单装依赖（本地模型组件的锁带哈希钉着几个包的版本，和官方版不全一样），
 * 同一份源码导出来的 OpenAPI 可能差几处。出包时用两套依赖各导一份逐项比：产品表 openapiAllowedDrift 里写明的
 * 那几处放行，多出任何一处就让出包失败，不让 Me 带着和前端类型对不上的接口出去；写了却没出现的一处也算失败，
 * 提醒把放行清单删掉（依赖对齐以后清单应当是空的）。
 *
 * 差异的路径用 JSON Pointer 的写法（/components/schemas/<名字>/properties/<字段>/<键>），数组下标写成 [i]。
 */

/** sidecar-openapi-drift.mjs 的两个参数：官方版依赖的 python、这个形态的 python。 */
export const DRIFT_OPTION = { REFERENCE: "reference-python", PRODUCT: "product-python" };

export const DRIFT_KIND = {
  /** 只有产品形态那一份有。 */
  ADDED: "added",
  /** 只有官方版那一份有。 */
  REMOVED: "removed",
  /** 两份都有，值不同（类型不同也算）。 */
  CHANGED: "changed",
};

const PREVIEW_CHARS = 160;

function kindOf(value) {
  if (Array.isArray(value)) return "array";
  return value === null ? "null" : typeof value;
}

function walk(reference, product, at, out) {
  const kind = kindOf(reference);
  if (kind !== kindOf(product)) {
    out.push({ kind: DRIFT_KIND.CHANGED, path: at, reference, product });
    return;
  }
  if (kind === "object") {
    const keys = [...new Set([...Object.keys(reference), ...Object.keys(product)])].sort();
    for (const key of keys) {
      const next = `${at}/${key}`;
      if (!(key in reference))
        out.push({ kind: DRIFT_KIND.ADDED, path: next, product: product[key] });
      else if (!(key in product))
        out.push({ kind: DRIFT_KIND.REMOVED, path: next, reference: reference[key] });
      else walk(reference[key], product[key], next, out);
    }
    return;
  }
  if (kind === "array") {
    if (reference.length !== product.length) {
      out.push({ kind: DRIFT_KIND.CHANGED, path: at, reference, product });
      return;
    }
    reference.forEach((item, index) => walk(item, product[index], `${at}[${index}]`, out));
    return;
  }
  if (reference !== product) out.push({ kind: DRIFT_KIND.CHANGED, path: at, reference, product });
}

/** 两份 OpenAPI（已解析的 JSON）逐项比，返回差异清单，按路径排好。 */
export function openapiDrift(reference, product) {
  const out = [];
  walk(reference, product, "", out);
  return out;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 放行清单里的一条和一处差异是不是同一处：种类、路径、两边的值都要一样。 */
function matches(allowed, drift) {
  return (
    allowed.kind === drift.kind &&
    allowed.path === drift.path &&
    same(allowed.reference, drift.reference) &&
    same(allowed.product, drift.product)
  );
}

/**
 * 对放行清单：unexpected 是清单里没有的差异（有就失败），stale 是清单里写了却没出现的（也失败：该删了），
 * allowed 是放行了的。
 */
export function judgeDrift(drift, allowedList) {
  const unexpected = drift.filter((item) => !allowedList.some((allowed) => matches(allowed, item)));
  const allowed = drift.filter((item) => !unexpected.includes(item));
  const stale = allowedList.filter((entry) => !drift.some((item) => matches(entry, item)));
  return { unexpected, allowed, stale, failed: unexpected.length > 0 || stale.length > 0 };
}

const preview = (value) =>
  value === undefined ? "（没有）" : JSON.stringify(value).slice(0, PREVIEW_CHARS);

/** 一处差异写成一行：种类、路径、官方版 → 产品形态。 */
export function driftLine(item) {
  return `${item.kind} ${item.path}：${preview(item.reference)} → ${preview(item.product)}`;
}
