/**
 * 侧栏面板发起 Agent 时由界面决定的部分（契约 §3.1、§10 第 12、17、25 条）。
 *
 * - 「当前对话」＝面板锚定的对话（在哪个对话里打开就锚在哪）；还没有锚点时用用户此刻看着的对话，
 *   并在发出时把面板锚上去。
 * - 锚在草稿上：引擎新建出真实对话，这里把草稿迁成这条对话——草稿上点亮的插件、锚着的面板、
 *   安全档、档位、项目一起迁，输入框里没发出去的字也跟过去；用户此刻正看着草稿就切到新对话
 *   （草稿变成了这条对话，不算切走），正看着别的对话就不切。做法和用户自己从草稿发消息一样。
 * - 面板锚着的对话已被删掉：引擎按新建处理，面板改锚到新对话，不动草稿。
 * - `thread.kind` 为 new 或 id：不动锚点、不迁草稿、不切对话。
 * - 面板发布过快照就带工作区绑定，没发布过不带，不因此拒绝。
 */
import { PLUGIN_ORIGIN_SURFACE } from "../../../entities/chat/pluginOrigin";
import type { PluginBindingPayload } from "../../../entities/chat/sendTypes";
import { savePluginWorkspaceCaptureAttachment } from "../../../platform/pluginWorkspace";
import { adoptDraftInto, draftThreadPatch } from "../../../stores/chatActions/draftAdoption";
import { useChatStore } from "../../../stores/chatStore";
import type { WorkspaceLeafId } from "../../../stores/workspaceLayoutTree";
import { moveComposerDraft } from "../../chat/draft/composerDraftStorage";
import { COMPOSER_DRAFT_FLUSH_EVENT, NEW_THREAD_DRAFT_KEY } from "../../chat/draft/constants";
import {
  activationThreadKey,
  DRAFT_ACTIVATION_KEY,
  usePluginActivationStore,
} from "../pluginActivationStore";
import { usePluginWorkspaceStore, type PluginWorkspaceEntry } from "../pluginWorkspaceStore";
import type { AgentBridgeSurface, AgentSendContext } from "./dispatch";

/**
 * 草稿变成 `threadId` 这条真实对话。输入框草稿按对话 id 存、草稿页用固定键：先让输入框把防抖中的
 * 内容落盘，再把它从固定键挪到新对话 id 下（新对话 id 下已有草稿就不挪，草稿页是空的就什么都不写）。
 */
export function adoptDraftAsThread(threadId: string): void {
  const viewingDraft = useChatStore.getState().activeThreadId === null;
  adoptDraftInto(threadId);
  useChatStore.setState((state) => draftThreadPatch(state, threadId));
  window.dispatchEvent(new Event(COMPOSER_DRAFT_FLUSH_EVENT));
  moveComposerDraft(NEW_THREAD_DRAFT_KEY, threadId);
  if (viewingDraft) useChatStore.getState().switchThread(threadId);
}

/** 面板发布过快照时随消息带的绑定；同一个面板位置已换了实例、或没发布过快照时不带。 */
function workspaceBindings(
  leafId: WorkspaceLeafId,
  instanceId: string,
): PluginBindingPayload[] | undefined {
  const entry = usePluginWorkspaceStore.getState().sessions[leafId];
  if (!entry || entry.session.instance_id !== instanceId || entry.snapshotVersion === null) {
    return undefined;
  }
  return [
    {
      kind: "surface",
      instance_id: entry.session.instance_id,
      plugin_id: entry.session.plugin_id,
      plugin_version: entry.definition.pluginVersion,
      workspace_id: entry.session.workspace_id,
      snapshot_version: entry.snapshotVersion,
      skill_name: `plugin.${entry.session.plugin_id}`,
    },
  ];
}

function workspaceSendContext(leafId: WorkspaceLeafId, instanceId: string): AgentSendContext {
  const anchored = usePluginActivationStore.getState().surfaceAnchors[leafId];
  const anchorKey = anchored ?? activationThreadKey(useChatStore.getState().activeThreadId);
  const onDraft = anchorKey === DRAFT_ACTIVATION_KEY;
  const pluginBindings = workspaceBindings(leafId, instanceId);
  return {
    anchorThreadId: onDraft ? null : anchorKey,
    ...(pluginBindings ? { pluginBindings } : {}),
    onThreadReady: (threadId, created, current) => {
      if (!current) return;
      if (created && onDraft) adoptDraftAsThread(threadId);
      // 草稿迁移已把锚在草稿上的面板带过去；这里补上没有锚点、和锚着的对话已被删的两种情形。
      if (!anchored || created) {
        usePluginActivationStore.getState().anchorSurface(leafId, threadId);
      }
    },
  };
}

/** 侧栏面板实例对应的 Agent 入口参数。 */
export function workspaceAgentSurface(
  leafId: WorkspaceLeafId,
  entry: PluginWorkspaceEntry,
): AgentBridgeSurface {
  const { session, definition } = entry;
  const instanceId = session.instance_id;
  return {
    origin: {
      pluginId: session.plugin_id,
      instanceId,
      surfaceKind: PLUGIN_ORIGIN_SURFACE.WORKSPACE,
    },
    capabilities: definition.capabilities,
    sendContext: () => workspaceSendContext(leafId, instanceId),
    saveCapture: (capture, threadId) =>
      savePluginWorkspaceCaptureAttachment(
        instanceId,
        capture.blobId,
        threadId,
        capture.providerId,
      ),
  };
}
