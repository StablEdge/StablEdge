import { requireAccountScopeToken } from "../../platform/accountScope";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { pickSaveFilePath } from "../../platform/dialog";
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { requestAbilityInstall } from "../../stores/abilityInstallRequestStore";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useChatStore } from "../../stores/chatStore";
import { useEditChangesStore } from "../../stores/editChangesStore";
import type { ExternalEditor } from "../../generated/commands";
import { previewHtmlInBrowserTab } from "../../components/editor/htmlOpen";
import { showEditorPane } from "../chat-peek/chatPeekStore";
import { openChatFile } from "../chat-peek/openFromChat";
import { openWith as openBySettings } from "../open-with/openWith";
import type { OpenAction } from "../open-with/openWithTypes";
import {
  ARTIFACT_LOG_LABEL,
  ARTIFACT_SAVE_FILTER_EXTENSIONS,
  ARTIFACT_SAVE_FILTER_NAME,
  ARTIFACT_SOURCE,
  SUBAGENT_REPORT_SUFFIX,
} from "./constants";
import type { ArtifactCardLabels, ArtifactItem } from "./types";

/** 这些打开方式会把工作区让给刚打开的内容，产物浮层顺手收起。 */
const PANEL_CLOSING_OPEN_KINDS: ReadonlySet<OpenAction["kind"]> = new Set([
  "app",
  "mediaViewer",
  "pluginInstall",
  "themeImport",
]);

export function useArtifactLabels(): ArtifactCardLabels {
  const { t } = useTranslation("artifacts");
  return useMemo(
    () => ({
      openWorkspace: t("action.openWorkspace"),
      openFile: t("action.openFile"),
      revealFolder: t("action.revealFolder"),
      saveAs: t("action.saveAs"),
      install: t("action.install"),
      saveToProject: t("action.saveToProject"),
      source: {
        generated: t("source.generated"),
        found: t("source.found"),
        modified: t("source.modified"),
        reference: t("source.reference"),
        subagent_report: t("source.subagent_report"),
        default: t("source.default"),
      },
    }),
    [t],
  );
}

/** 调研报告卡片能否「存入项目」：要知道属于哪个对话、文件名能还原出 worker_id。 */
export function reportWorkerId(item: ArtifactItem): string | null {
  if (item.source !== ARTIFACT_SOURCE.SUBAGENT_REPORT || !item.threadId) return null;
  if (!item.fileName.endsWith(SUBAGENT_REPORT_SUFFIX)) return null;
  const workerId = item.fileName.slice(0, -SUBAGENT_REPORT_SUFFIX.length);
  return workerId || null;
}

export function useArtifactActions(item: ArtifactItem) {
  const [busy, setBusy] = useState(false);

  const runBusy = async (operation: () => Promise<void>, logLabel: string) => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      logger.error(`${logLabel} error:`, error);
    } finally {
      setBusy(false);
    }
  };

  const openWorkspace = () =>
    void runBusy(async () => {
      const path = await invokeCmd(CMD.AGENT_OUTPUT_RESOLVE, {
        storedPath: item.storedPath,
        threadId: item.threadId ?? null,
      });
      // 固定的窗口打开文件后保持展开；浮层的收起，把工作区让给刚打开的文件。
      useArtifactOutputStore.getState().requestClosePanel();
      await openChatFile(path);
    }, ARTIFACT_LOG_LABEL.OPEN_WORKSPACE);

  /** 主动作（点卡片 / 行）：按「打开方式」设置打开；开在应用内时把浮层收起。 */
  const openDefault = () =>
    void runBusy(async () => {
      const path = await invokeCmd(CMD.AGENT_OUTPUT_RESOLVE, {
        storedPath: item.storedPath,
        threadId: item.threadId ?? null,
      });
      const action = await openBySettings({ path, source: "artifact" });
      // 应用内打开、进媒体查看器（可播视频）或弹插件包安装审阅时都把浮层收起。
      if (PANEL_CLOSING_OPEN_KINDS.has(action.kind)) {
        useArtifactOutputStore.getState().requestClosePanel();
      }
    }, ARTIFACT_LOG_LABEL.OPEN_WORKSPACE);

  const open = () =>
    void runBusy(
      () =>
        invokeCmd(CMD.AGENT_OUTPUT_OPEN, {
          storedPath: item.storedPath,
          threadId: item.threadId ?? null,
        }),
      ARTIFACT_LOG_LABEL.OPEN,
    );

  const reveal = () =>
    void runBusy(
      () =>
        invokeCmd(CMD.AGENT_OUTPUT_REVEAL, {
          storedPath: item.storedPath,
          threadId: item.threadId ?? null,
        }),
      ARTIFACT_LOG_LABEL.REVEAL,
    );

  const saveAs = async () => {
    const destination = await pickSaveFilePath({
      defaultPath: item.fileName,
      filters: [{ name: ARTIFACT_SAVE_FILTER_NAME, extensions: ARTIFACT_SAVE_FILTER_EXTENSIONS }],
    });
    if (!destination) return;
    await runBusy(
      () =>
        invokeCmd(CMD.AGENT_OUTPUT_SAVE_AS, {
          storedPath: item.storedPath,
          destPath: destination,
          threadId: item.threadId ?? null,
          scopeToken: requireAccountScopeToken(),
        }),
      ARTIFACT_LOG_LABEL.SAVE_AS,
    );
  };

  const workerId = reportWorkerId(item);
  /** 复制到项目根 `docs/subagent-reports/`，记入本对话改动，然后在工作区打开存好的文件。 */
  const saveToProject =
    workerId && item.threadId
      ? () => {
          const threadId = item.threadId as string;
          void runBusy(async () => {
            const saved = await invokeCmd(CMD.SUBAGENT_REPORT_SAVE_TO_PROJECT, {
              threadId,
              workerId,
              title: item.title?.trim() || workerId,
              scopeToken: requireAccountScopeToken(),
            });
            await useEditChangesStore
              .getState()
              .refresh(threadId)
              .catch(() => undefined);
            useArtifactOutputStore.getState().requestClosePanel();
            await openChatFile(saved.path);
          }, ARTIFACT_LOG_LABEL.SAVE_TO_PROJECT);
        }
      : undefined;

  const openWith = (editor: ExternalEditor) =>
    void runBusy(async () => {
      const path = await invokeCmd(CMD.AGENT_OUTPUT_RESOLVE, {
        storedPath: item.storedPath,
        threadId: item.threadId ?? null,
      });
      await invokeCmd(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, { editorId: editor.id, path, line: null });
    }, ARTIFACT_LOG_LABEL.OPEN_WITH);

  const openInBrowserTab = () =>
    void runBusy(async () => {
      const path = await invokeCmd(CMD.AGENT_OUTPUT_RESOLVE, {
        storedPath: item.storedPath,
        threadId: item.threadId ?? null,
      });
      useArtifactOutputStore.getState().requestClosePanel();
      showEditorPane();
      previewHtmlInBrowserTab(path, item.fileName);
    }, ARTIFACT_LOG_LABEL.OPEN_BROWSER);

  const openInSystemBrowser = () =>
    void runBusy(async () => {
      const path = await invokeCmd(CMD.AGENT_OUTPUT_RESOLVE, {
        storedPath: item.storedPath,
        threadId: item.threadId ?? null,
      });
      await invokeCmd(CMD.FS_OPEN_IN_BROWSER, { path });
    }, ARTIFACT_LOG_LABEL.OPEN_BROWSER);

  const remove = async () => {
    const id = item.id;
    if (!id) return;
    await runBusy(async () => {
      await invokeCmd(CMD.AGENT_OUTPUT_DELETE, { id, scopeToken: requireAccountScopeToken() });
      useArtifactOutputStore.getState().remove(id);
      const threadId = item.threadId;
      if (!threadId) return;
      useChatStore.setState((state) => {
        const outputs = state.fileOutputsByThread[threadId];
        if (!outputs?.some((output) => output.id === id)) return {};
        return {
          fileOutputsByThread: {
            ...state.fileOutputsByThread,
            [threadId]: outputs.filter((output) => output.id !== id),
          },
        };
      });
    }, ARTIFACT_LOG_LABEL.DELETE);
  };

  /**
   * 安装只做投递：真正的读包与权限审阅都在能力页（见 `abilityInstallRequestStore`），
   * 产物卡片不碰安装本身。顺手收起产物面板，否则跳过去的能力页会被下拉浮层盖住。
   */
  const install = () => {
    useArtifactOutputStore.getState().closePanel();
    requestAbilityInstall(item.storedPath);
  };

  return {
    busy,
    openDefault,
    openWorkspace,
    open,
    openWith,
    openInBrowserTab,
    openInSystemBrowser,
    reveal,
    saveAs,
    saveToProject,
    remove,
    install,
  };
}
