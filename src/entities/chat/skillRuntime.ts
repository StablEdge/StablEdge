import type { ChatSegment, SkillRuntimeStateItem } from "./types";

export const SKILL_RUNTIME_METADATA_KEY = "skillRuntimeState";

export function isSkillRuntimeStateItem(value: unknown): value is SkillRuntimeStateItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.skill_name === "string" &&
    item.skill_name.length > 0 &&
    typeof item.fingerprint === "string" &&
    Array.isArray(item.loaded_section_ids) &&
    item.loaded_section_ids.every((sectionId) => typeof sectionId === "string") &&
    typeof item.last_used_at === "number" &&
    Number.isFinite(item.last_used_at)
  );
}

export function parseSkillRuntimeState(value: unknown): SkillRuntimeStateItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isSkillRuntimeStateItem).map((item) => ({
    skill_name: item.skill_name,
    fingerprint: item.fingerprint,
    loaded_section_ids: [...item.loaded_section_ids],
    last_used_at: item.last_used_at,
  }));
}

/**
 * Latest segment metadata is the branch-local runtime truth. Undo, resend and
 * branch operations naturally roll back because removed segments are ignored.
 */
export function extractSkillRuntimeState(segments: ChatSegment[]): SkillRuntimeStateItem[] {
  const ordered = [...segments].sort(
    (left, right) => right.seqNo - left.seqNo || right.createdAt - left.createdAt,
  );
  for (const segment of ordered) {
    const runtime = parseSkillRuntimeState(segment.metadata?.[SKILL_RUNTIME_METADATA_KEY]);
    if (runtime.length > 0) return runtime;
    if (Array.isArray(segment.metadata?.[SKILL_RUNTIME_METADATA_KEY])) return [];
  }
  return [];
}
