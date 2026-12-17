/**
 * 「Agent · 新对话」展开区：新对话放进哪个工作区、用哪个模型。用原生下拉，键盘与读屏都现成；
 * 模型第一项是「默认 · 模型名」，选它就不传模型，由宿主沿用窗口默认模型。
 */
import { useTranslation } from "react-i18next";
import type { ChatModel } from "../../../stores/modelStore";
import type { WorkspaceInfo } from "../../../generated/commands";
import { ISSUE_I18N_NS } from "../constants";
import { modelDisplayName, modelNameOf } from "./assigneePanelLogic";
import {
  ASSIGNEE_PANEL_KEY,
  ASSIGNEE_PANEL_TEST_ID,
  PANEL_DEFAULT_MODEL_VALUE,
  PANEL_NO_WORKSPACE_KEY,
} from "./panelConstants";
import {
  PANEL_FORM_CLASS,
  PANEL_FORM_KEY_CLASS,
  PANEL_FORM_VALUE_CLASS,
  PANEL_SELECT_CLASS,
} from "./panelStyles";

export interface NewThreadFieldsProps {
  workspaceUuid: string;
  modelKey: string;
  workspaces: readonly WorkspaceInfo[];
  models: readonly ChatModel[];
  defaultModelKey: string;
  onWorkspaceChange: (uuid: string) => void;
  onModelChange: (key: string) => void;
}

export function NewThreadFields({
  workspaceUuid,
  modelKey,
  workspaces,
  models,
  defaultModelKey,
  onWorkspaceChange,
  onModelChange,
}: NewThreadFieldsProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const defaultName = modelNameOf(models, defaultModelKey);
  const defaultLabel = defaultName
    ? t(ASSIGNEE_PANEL_KEY.modelDefault, { name: defaultName })
    : t(ASSIGNEE_PANEL_KEY.defaultModel);
  return (
    <dl className={PANEL_FORM_CLASS}>
      <dt className={PANEL_FORM_KEY_CLASS}>{t(ASSIGNEE_PANEL_KEY.workspace)}</dt>
      <dd className={PANEL_FORM_VALUE_CLASS}>
        <select
          className={PANEL_SELECT_CLASS}
          value={workspaceUuid}
          aria-label={t(ASSIGNEE_PANEL_KEY.workspace)}
          data-testid={ASSIGNEE_PANEL_TEST_ID.workspaceSelect}
          onChange={(event) => onWorkspaceChange(event.target.value)}
        >
          {workspaces.map((workspace) => (
            <option key={workspace.uuid} value={workspace.uuid}>
              {workspace.name}
            </option>
          ))}
          <option value={PANEL_NO_WORKSPACE_KEY}>{t(ASSIGNEE_PANEL_KEY.noWorkspace)}</option>
        </select>
      </dd>
      <dt className={PANEL_FORM_KEY_CLASS}>{t(ASSIGNEE_PANEL_KEY.model)}</dt>
      <dd className={PANEL_FORM_VALUE_CLASS}>
        <select
          className={PANEL_SELECT_CLASS}
          value={modelKey}
          aria-label={t(ASSIGNEE_PANEL_KEY.model)}
          data-testid={ASSIGNEE_PANEL_TEST_ID.modelSelect}
          onChange={(event) => onModelChange(event.target.value)}
        >
          <option value={PANEL_DEFAULT_MODEL_VALUE}>{defaultLabel}</option>
          {models.map((model) => (
            <option key={model.key} value={model.key}>
              {modelDisplayName(model)}
            </option>
          ))}
        </select>
      </dd>
    </dl>
  );
}
