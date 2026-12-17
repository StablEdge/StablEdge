export type GlobalFolderGateState = "loading" | "error" | "setup" | "ready";

export function resolveGlobalFolderGate(
  state: {
    projects_home_configured: boolean;
    projects_home_availability?: string;
  } | null,
  loading: boolean,
  error: string | null,
): GlobalFolderGateState {
  if (state) {
    return state.projects_home_configured && state.projects_home_availability !== "unavailable"
      ? "ready"
      : "setup";
  }
  if (loading || !error) return "loading";
  return "error";
}
