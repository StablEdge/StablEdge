/**
 * 来源查表（0.4.7 P1）：前端认识哪些来源、某个来源在规格表里是哪一行、来源名取哪个 i18n 键。
 * 真源是宿主 `src-tauri/src/issues/platform/table.rs`，经 codegen 生成 `generated/platformSpec.ts`。
 * 业务代码按这里查表，不写平台名分支；以后接新平台只在宿主表里加一行。
 */
import {
  BUILTIN_INTAKE_SOURCES,
  BUILTIN_ISSUE_SOURCES,
  PLATFORM_EXTERNAL_TAG_GROUP,
  PLATFORM_SPECS,
  type PlatformSpecRow,
} from "../../generated/platformSpec";

const BUILTIN_ISSUE: ReadonlySet<string> = new Set(BUILTIN_ISSUE_SOURCES);
const BUILTIN_INTAKE: ReadonlySet<string> = new Set(BUILTIN_INTAKE_SOURCES);
const SPEC_BY_ID: ReadonlyMap<string, PlatformSpecRow> = new Map(
  PLATFORM_SPECS.map((row) => [row.id, row]),
);

/** 不认识的来源（宿主比前端新、或者库里留着的旧值）统一用这个 i18n 尾段兜底。 */
export const UNKNOWN_SOURCE_I18N_ID = PLATFORM_EXTERNAL_TAG_GROUP;

/** 规格表里的那一行；内置来源里只有外部平台（GitHub、飞书等）有行，Agent / 同事 / 手动等没有。 */
export function platformSpecOf(source: string): PlatformSpecRow | null {
  return SPEC_BY_ID.get(source) ?? null;
}

/** 宿主 `IssueSource` 的固定变体（含 Agent、同事、手动等自家来源）。 */
export function isBuiltinSource(source: string): boolean {
  return BUILTIN_ISSUE.has(source) || BUILTIN_INTAKE.has(source);
}

/** 规格表里登记、但不是固定变体的外部平台（宿主 `IssueSource::External`）。 */
export function isExternalPlatformSource(source: string): boolean {
  return platformSpecOf(source)?.external === true;
}

/** 前端认识的来源：固定变体或规格表里的外部平台。 */
export function isKnownSource(source: string): boolean {
  return isBuiltinSource(source) || isExternalPlatformSource(source);
}

/**
 * 来源名 i18n 键的尾段：认识的来源原样用自己的 id，不认识的归到 `external`（「外部平台」），
 * 避免界面上露出裸键。调用方拼自己的前缀：`${PREFIX}${sourceI18nId(source)}`。
 */
export function sourceI18nId(source: string): string {
  return isKnownSource(source) ? source : UNKNOWN_SOURCE_I18N_ID;
}
