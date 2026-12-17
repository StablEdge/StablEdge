/**
 * 主题的字号偏移（`typography.offset`，每档 -2…+4 整数 px）叠到显示设置给出的字号档上。
 *
 * 叠完仍守住两条：小字下限（micro ≥ 11、caption ≥ 12，与 `stores/typeScale.ts` 一致），
 * 各档自小到大不减（偏移不同可能把相邻两档顺序打乱）。
 */
import type { TypeScale, TypeScaleTier } from "../../../stores/typeScale";
import { TYPE_SCALE_TIERS } from "../../../stores/typeScale";

export const TYPE_OFFSET_MIN = -2;
export const TYPE_OFFSET_MAX = 4;

const TIER_FLOOR: Partial<Record<TypeScaleTier, number>> = { micro: 11, caption: 12 };

export type TypeScaleOffset = Partial<Record<TypeScaleTier, number>>;

/** 只留合法档名与范围内的整数；全是 0 时返回 null。 */
export function normalizeTypeOffset(
  raw: Partial<Record<string, number>> | null | undefined,
): TypeScaleOffset | null {
  if (!raw) return null;
  const out: TypeScaleOffset = {};
  let any = false;
  for (const tier of TYPE_SCALE_TIERS) {
    const value = raw[tier];
    if (typeof value !== "number" || !Number.isInteger(value) || value === 0) continue;
    out[tier] = Math.min(TYPE_OFFSET_MAX, Math.max(TYPE_OFFSET_MIN, value));
    any = true;
  }
  return any ? out : null;
}

export function applyTypeOffset(scale: TypeScale, offset: TypeScaleOffset | null): TypeScale {
  if (!offset) return scale;
  const out = { ...scale };
  let previous = 0;
  for (const tier of TYPE_SCALE_TIERS) {
    const shifted = scale[tier] + (offset[tier] ?? 0);
    const floored = Math.max(shifted, TIER_FLOOR[tier] ?? 0);
    out[tier] = Math.max(floored, previous);
    previous = out[tier];
  }
  return out;
}
