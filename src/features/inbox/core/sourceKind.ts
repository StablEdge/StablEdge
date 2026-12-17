import { SOURCE_KIND } from "./constants";
import type { SourceKind } from "./types";

const KNOWN_SOURCE_KINDS: readonly string[] = Object.values(SOURCE_KIND);

export function isSourceKind(raw: unknown): raw is SourceKind {
  return typeof raw === "string" && KNOWN_SOURCE_KINDS.includes(raw);
}

/** 未知值（新版本来源、拼写错误、非字符串）一律降级为 unknown，不抛错。 */
export function parseSourceKind(raw: unknown): SourceKind {
  return isSourceKind(raw) ? raw : SOURCE_KIND.UNKNOWN;
}
