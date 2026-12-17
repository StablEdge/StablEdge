import { create } from "zustand";

/** 与 sidecar `SSE.PROJECT_INSTRUCTIONS_SKIPPED` 的 reason 取值一致。 */
export type ProjectInstructionSkipReason =
  | "file_too_large"
  | "chain_too_large"
  | "target_invalid"
  | "unsafe_path"
  | "host_rejected"
  | "invalid_snapshot"
  | "unavailable";

const KNOWN_REASONS: ReadonlySet<string> = new Set<ProjectInstructionSkipReason>([
  "file_too_large",
  "chain_too_large",
  "target_invalid",
  "unsafe_path",
  "host_rejected",
  "invalid_snapshot",
  "unavailable",
]);

export interface ProjectInstructionSkip {
  reason: ProjectInstructionSkipReason;
  detail: string;
}

interface ProjectInstructionNoticeState {
  byThread: Record<string, ProjectInstructionSkip[]>;
  report: (threadId: string, skip: ProjectInstructionSkip) => void;
  dismiss: (threadId: string) => void;
}

export const useProjectInstructionNoticeStore = create<ProjectInstructionNoticeState>()((set) => ({
  byThread: {},
  report: (threadId, skip) =>
    set((state) => {
      const current = state.byThread[threadId] ?? [];
      if (current.some((s) => s.reason === skip.reason && s.detail === skip.detail)) return {};
      return { byThread: { ...state.byThread, [threadId]: [...current, skip] } };
    }),
  dismiss: (threadId) =>
    set((state) => {
      if (!state.byThread[threadId]) return {};
      const { [threadId]: _removed, ...byThread } = state.byThread;
      return { byThread };
    }),
}));

export function parseProjectInstructionSkip(evt: Record<string, unknown>): ProjectInstructionSkip {
  const reason =
    typeof evt.reason === "string" && KNOWN_REASONS.has(evt.reason) ? evt.reason : "unavailable";
  return {
    reason: reason as ProjectInstructionSkipReason,
    detail: typeof evt.detail === "string" ? evt.detail : "",
  };
}
