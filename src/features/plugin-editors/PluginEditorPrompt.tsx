import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckSquare, Puzzle, Square } from "../../shared/ui/icons";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { logger } from "../../platform/log";
import { extOfPath } from "../open-with/openChoices";
import { pluginChoiceOf } from "../open-with/openWithTypes";
import { pluginLabel } from "../plugin-workspace/pluginWorkspaceLabels";
import { openPluginEditor } from "./openPluginEditor";
import { promptCandidatesForExt, type PluginEditorCandidate } from "./pluginEditorCatalog";
import { PLUGIN_EDITOR_ICON_SIZE, PLUGIN_EDITOR_REMEMBER_DEFAULT } from "./pluginEditorConstants";
import { rememberPluginEditorChoice } from "./pluginEditorPrefs";
import {
  usePluginEditorPromptStore,
  type PluginEditorPromptRequest,
} from "./pluginEditorPromptStore";
import { usePluginEditorCandidateList } from "./pluginEditorStore";

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** 全局唯一的「用插件打开？」提示框；没有请求时不渲染。 */
export function PluginEditorPrompt() {
  // 应用里只挂一次：在这里启动候选缓存与生命周期订阅。
  usePluginEditorCandidateList();
  const prompt = usePluginEditorPromptStore((s) => s.prompt);
  const close = usePluginEditorPromptStore((s) => s.close);
  if (!prompt) return null;
  return <PluginEditorPromptDialog key={prompt.request.path} prompt={prompt} onClose={close} />;
}

function PluginEditorPromptDialog({
  prompt,
  onClose,
}: {
  prompt: PluginEditorPromptRequest;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("common");
  const [remember, setRemember] = useState(true);
  const path = prompt.request.path;
  const ext = extOfPath(path);
  // `priority: "option"` 的编辑器只在「打开方式」菜单里，不列在这里。
  const candidates = promptCandidatesForExt(usePluginEditorCandidateList(), ext);

  const pickPlugin = (candidate: PluginEditorCandidate) => {
    onClose();
    if (remember) {
      rememberPluginEditorChoice(ext, pluginChoiceOf(candidate.pluginId, candidate.editorId));
    }
    openPluginEditor(path, candidate.pluginId, candidate.editorId);
  };

  const pickDefault = () => {
    onClose();
    if (remember) rememberPluginEditorChoice(ext, PLUGIN_EDITOR_REMEMBER_DEFAULT);
    void prompt
      .openDefault()
      .catch((error: unknown) => logger.warn("[plugin-editor] 默认方式打开失败", error));
  };

  const title = t("pluginEditor.prompt.title", { name: baseName(path) });
  return (
    <AppModal variant="compact" onClose={onClose} onLightDismiss={onClose}>
      <AppModalHeader
        title={title}
        description={t("pluginEditor.prompt.description", { ext })}
        closeLabel={t("openWith.picker.close")}
      />
      <AppModalBody className="pt-0">
        <ul className="flex flex-col gap-0.5" aria-label={title}>
          {candidates.map((candidate) => (
            <li key={`${candidate.pluginId}/${candidate.editorId}`}>
              <button
                type="button"
                onClick={() => pickPlugin(candidate)}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-body text-fg transition-colors hover:bg-surface-hover"
              >
                <Puzzle size={PLUGIN_EDITOR_ICON_SIZE} className="text-fg-muted" />
                <span className="min-w-0 flex-1 truncate">
                  {t("pluginEditor.prompt.openWithPlugin", {
                    name: pluginLabel(candidate.definition, i18n.language),
                  })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </AppModalBody>
      <AppModalFooter align="between">
        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          onClick={() => setRemember((v) => !v)}
          className="flex items-center gap-2 text-caption text-fg-secondary hover:text-fg"
        >
          {remember ? <CheckSquare size={14} /> : <Square size={14} />}
          {t("pluginEditor.prompt.remember")}
        </button>
        <button
          type="button"
          onClick={pickDefault}
          className="rounded-lg px-3 py-1.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("pluginEditor.prompt.openDefault")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
