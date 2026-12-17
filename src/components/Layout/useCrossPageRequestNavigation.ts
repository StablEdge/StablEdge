import { useEffect } from "react";
import { useMcpFocusRequestStore } from "../../features/abilities/mcp/mcpFocusRequestStore";
import { useIssueDraftRequestStore } from "../../features/issues/issueDraftRequestStore";
import { useIssuesPageRequestStore } from "../../features/issues/issuesPageRequestStore";
import { useCloudLocateStore } from "../../features/knowledge-base/cloud-link/cloudLocateStore";
import { useRemoteControlPageRequestStore } from "../../features/remote-control/remoteControlPageRequestStore";
import { useWorkflowRunsRequestStore } from "../../features/task/schedule/workflowRunsRequest";
import { useScheduleCenterRequestStore } from "../../features/thread-schedule/titlebar/scheduleCenterRequest";
import { useAbilityFocusRequestStore } from "../../stores/abilityFocusRequestStore";
import { useAbilityInstallRequestStore } from "../../stores/abilityInstallRequestStore";
import { useChatPageRequestStore } from "../../stores/chatPageRequestStore";
import { useTaskOpenRequestStore } from "../../stores/taskOpenRequestStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_EDITOR_PANEL_HIDDEN, type SidebarTab } from "./layoutPrefs";

/**
 * 跨页请求只负责投递，切页与接手分两边：这里把页面切到目标页，请求留给目标页
 * 取走（它此刻可能还没挂载，所以不能在这里清）。
 */
export function useCrossPageRequestNavigation(setActiveTab: (tab: SidebarTab) => void): void {
  const abilityInstallPath = useAbilityInstallRequestStore((s) => s.path);
  useEffect(() => {
    if (abilityInstallPath) setActiveTab("skills");
  }, [abilityInstallPath, setActiveTab]);

  const abilityFocusRequest = useAbilityFocusRequestStore((s) => s.request);
  useEffect(() => {
    if (abilityFocusRequest) setActiveTab("skills");
  }, [abilityFocusRequest, setActiveTab]);

  const mcpFocusRequest = useMcpFocusRequestStore((s) => s.request);
  useEffect(() => {
    if (mcpFocusRequest) setActiveTab("skills");
  }, [mcpFocusRequest, setActiveTab]);

  const taskOpenRequest = useTaskOpenRequestStore((s) => s.taskId);
  useEffect(() => {
    if (taskOpenRequest) setActiveTab("task");
  }, [taskOpenRequest, setActiveTab]);

  const scheduleCenterRequest = useScheduleCenterRequestStore((s) => s.seq);
  useEffect(() => {
    if (scheduleCenterRequest) setActiveTab("task");
  }, [scheduleCenterRequest, setActiveTab]);

  const workflowRunsRequest = useWorkflowRunsRequestStore((s) => s.seq);
  useEffect(() => {
    if (workflowRunsRequest) setActiveTab("task");
  }, [workflowRunsRequest, setActiveTab]);

  const issueDraftRequest = useIssueDraftRequestStore((s) => s.draft);
  useEffect(() => {
    if (issueDraftRequest) setActiveTab("issues");
  }, [issueDraftRequest, setActiveTab]);

  const issuesPageRequest = useIssuesPageRequestStore((s) => s.seq);
  useEffect(() => {
    if (issuesPageRequest) setActiveTab("issues");
  }, [issuesPageRequest, setActiveTab]);

  const cloudLocateSeq = useCloudLocateStore((s) => s.request?.seq);
  useEffect(() => {
    if (cloudLocateSeq) setActiveTab("kb");
  }, [cloudLocateSeq, setActiveTab]);

  const remoteControlRequest = useRemoteControlPageRequestStore((s) => s.seq);
  useEffect(() => {
    if (remoteControlRequest) setActiveTab("remote-control");
  }, [remoteControlRequest, setActiveTab]);

  const chatRequest = useChatPageRequestStore((s) => s.seq);
  useEffect(() => {
    if (!chatRequest) return;
    if (useChatPageRequestStore.getState().showEditor) {
      useUiPreferences.getState().set(PREF_KEY_EDITOR_PANEL_HIDDEN, "0");
    }
    setActiveTab("chat");
  }, [chatRequest, setActiveTab]);
}
