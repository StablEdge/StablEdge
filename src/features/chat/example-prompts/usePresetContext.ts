/**
 * 预置显示条件要用的数据：都读已有 store，不额外发请求。
 * 产物列表只在产物栏拉过之后才有；没拉过时「继续完善某文件」这条就不出现。
 */
import { useMemo } from "react";
import { WORKSPACE_KIND_LOCAL } from "../../../components/Layout/workspaceSidebar/constants";
import { useArtifactOutputStore } from "../../../stores/artifactOutputStore";
import { useChatStore } from "../../../stores/chatStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { useIssuesStore } from "../../issues/issuesStore";
import { countOpenIssues, countOtherThreads, recentArtifactName } from "./presetConditions";
import type { PresetContext } from "./presets";

export function usePresetContext(threadId: string | null): PresetContext {
  const otherThreadCount = useChatStore((s) => countOtherThreads(s.threads, threadId));
  const openTaskCount = useIssuesStore((s) => countOpenIssues(s.issues));
  const inLocalProject = useWorkspaceStore(
    (s) => s.state?.active_workspace?.kind === WORKSPACE_KIND_LOCAL,
  );
  const artifacts = useArtifactOutputStore((s) => s.items);
  const artifactName = useMemo(() => recentArtifactName(artifacts, Date.now()), [artifacts]);
  return useMemo(
    () => ({ otherThreadCount, recentArtifactName: artifactName, inLocalProject, openTaskCount }),
    [otherThreadCount, artifactName, inLocalProject, openTaskCount],
  );
}
