/** 公式函数注册表：按名分发到聚合 / 查找 / 标量三类函数库，未登记的函数抛不支持。 */

import { AGGREGATE_FUNCTIONS } from "./xlsx-formula-fn-aggregate.mjs";
import { LOOKUP_FUNCTIONS } from "./xlsx-formula-fn-lookup.mjs";
import { SCALAR_FUNCTIONS } from "./xlsx-formula-fn-scalar.mjs";
import { UnsupportedFormulaError } from "./xlsx-formula-values.mjs";

const FUNCTIONS = new Map([...AGGREGATE_FUNCTIONS, ...LOOKUP_FUNCTIONS, ...SCALAR_FUNCTIONS]);

/** 每个实现签名为 `(args, name) => value`，同一实现可服务多个函数名。 */
export function callFunction(name, args) {
  const fn = FUNCTIONS.get(name);
  if (!fn) throw new UnsupportedFormulaError(name);
  return fn(args, name);
}
