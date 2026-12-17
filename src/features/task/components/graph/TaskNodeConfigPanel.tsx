/**
 * 任务画布右侧节点配置面板（按 nodeType 分派，展示组件只收 props，F3）。
 *
 * script / agent / llm 表单拆独立文件；其余节点为轻表单内联在本壳。
 * 通用节点（llm / condition / text_input）的 config 键为 runner 形状
 * （snake_case），保存时 `graphAdapter` 统一换形回 wire。
 */
import { ExternalLink, Trash2, X } from "../../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { taskNodeLabel } from "../../graphAdapter";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import { ConfigFieldsAgent } from "./ConfigFieldsAgent";
import { ConfigFieldsCondition } from "./ConfigFieldsCondition";
import { ConfigFieldsLlm } from "./ConfigFieldsLlm";
import { ConfigFieldsMediaGenerate } from "./ConfigFieldsMediaGenerate";
import { ConfigFieldsRemote } from "./ConfigFieldsRemote";
import { ConfigFieldsScript } from "./ConfigFieldsScript";
import { NodeIoTab } from "./NodeIoTab";
import { NodeLogsTab } from "./NodeLogsTab";
import { NodePortsTab } from "./NodePortsTab";
import { TaskVariableRefInput, type TaskVariableContext } from "./TaskVariableRefInput";

interface FieldsProps extends TaskVariableContext {
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}

function ConfigFieldsTextInput({ config, onChange, ...variableContext }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div>
      <label className={LABEL_CLASS}>{t("form.textContent")}</label>
      <TaskVariableRefInput
        value={String(config.content ?? "")}
        onChange={(content) => onChange({ content })}
        variableContext={variableContext}
        multiline
        rows={6}
        className="resize-y"
      />
    </div>
  );
}

function ConfigFieldsHumanReview({ config, onChange }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div>
      <label className={LABEL_CLASS}>{t("form.reviewInstruction")}</label>
      <textarea
        value={String(config.instruction ?? "")}
        onChange={(e) => onChange({ instruction: e.target.value })}
        rows={4}
        className={`${INPUT_CLASS} resize-y`}
      />
    </div>
  );
}

function ConfigFieldsNotify({ config, onChange }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("form.notifyTitle")}</label>
        <input
          value={String(config.title ?? "")}
          onChange={(e) => onChange({ title: e.target.value })}
          className={INPUT_CLASS}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.notifyBody")}</label>
        <textarea
          value={String(config.body ?? "")}
          onChange={(e) => onChange({ body: e.target.value })}
          rows={3}
          className={`${INPUT_CLASS} resize-y`}
        />
      </div>
    </div>
  );
}

function ConfigFieldsDelay({ config, onChange }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <label className={LABEL_CLASS}>
      {t("form.delaySeconds")}
      <input
        type="number"
        min={0}
        value={Number(config.delay_sec ?? 5)}
        onChange={(event) => onChange({ delay_sec: Number(event.target.value) })}
        className={INPUT_CLASS}
      />
    </label>
  );
}

function ConfigFieldsCode({ config, onChange }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      <label className={LABEL_CLASS}>{t("form.codeLanguage")}</label>
      <select
        value={String(config.language ?? "javascript")}
        onChange={(event) => onChange({ language: event.target.value })}
        className={INPUT_CLASS}
      >
        <option value="javascript">JavaScript</option>
        <option value="python">Python</option>
      </select>
      <label className={LABEL_CLASS}>{t("form.codeContent")}</label>
      <textarea
        value={String(config.code ?? "")}
        onChange={(event) => onChange({ code: event.target.value })}
        rows={12}
        className={`${INPUT_CLASS} resize-y font-mono`}
      />
    </div>
  );
}

function ConfigFieldsTemplate({ config, onChange, ...variableContext }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <label className={LABEL_CLASS}>
      {t("form.templateContent")}
      <TaskVariableRefInput
        value={String(config.template ?? "")}
        onChange={(template) => onChange({ template })}
        variableContext={variableContext}
        multiline
        rows={8}
        className="resize-y font-mono"
        placeholder="{{node.port}}"
      />
    </label>
  );
}

function ConfigFieldsAggregator({ config, onChange }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      <select
        value={String(config.strategy ?? "first")}
        onChange={(event) => onChange({ strategy: event.target.value })}
        className={INPUT_CLASS}
      >
        <option value="first">{t("form.aggregatorFirst")}</option>
        <option value="join">{t("form.aggregatorJoin")}</option>
        <option value="list">{t("form.aggregatorList")}</option>
      </select>
      {config.strategy === "join" && (
        <input
          value={String(config.separator ?? "\n")}
          onChange={(event) => onChange({ separator: event.target.value })}
          className={INPUT_CLASS}
          placeholder={t("form.separator")}
        />
      )}
    </div>
  );
}

function ConfigFieldsHttp({ config, onChange, ...variableContext }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      <select
        value={String(config.method ?? "GET")}
        onChange={(event) => onChange({ method: event.target.value })}
        className={INPUT_CLASS}
      >
        {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((method) => (
          <option key={method}>{method}</option>
        ))}
      </select>
      <label className={LABEL_CLASS}>{t("form.httpUrl")}</label>
      <TaskVariableRefInput
        value={String(config.url ?? "")}
        onChange={(url) => onChange({ url })}
        variableContext={variableContext}
        placeholder="https://example.com/api"
      />
      <label className={LABEL_CLASS}>{t("form.httpHeaders")}</label>
      <textarea
        defaultValue={JSON.stringify(config.headers ?? {}, null, 2)}
        onBlur={(event) => {
          try {
            onChange({ headers: JSON.parse(event.target.value) });
          } catch {
            // Keep the last valid headers object.
          }
        }}
        rows={5}
        className={`${INPUT_CLASS} resize-y font-mono`}
        placeholder='{"authorization":"Bearer ..."}'
      />
      <label className={LABEL_CLASS}>{t("form.httpBodyType")}</label>
      <select
        value={String(config.body_type ?? "none")}
        onChange={(event) => onChange({ body_type: event.target.value })}
        className={INPUT_CLASS}
      >
        {["none", "json", "form", "raw"].map((bodyType) => (
          <option key={bodyType}>{bodyType}</option>
        ))}
      </select>
      {config.body_type !== "none" && (
        <TaskVariableRefInput
          value={String(config.body ?? "")}
          onChange={(body) => onChange({ body })}
          variableContext={variableContext}
          multiline
          rows={6}
          className="resize-y font-mono"
        />
      )}
    </div>
  );
}

function ConfigFieldsIteration({ config, onChange, ...variableContext }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      <TaskVariableRefInput
        value={String(config.items ?? "")}
        onChange={(items) => onChange({ items })}
        variableContext={variableContext}
        className={INPUT_CLASS}
        placeholder={t("form.iterationItems")}
      />
      <label className={LABEL_CLASS}>{t("form.maxIterations")}</label>
      <input
        type="number"
        min={1}
        max={1000}
        value={Number(config.max_iterations ?? 100)}
        onChange={(event) => onChange({ max_iterations: Number(event.target.value) })}
        className={INPUT_CLASS}
      />
      <select
        value={String(config.error_strategy ?? "terminate")}
        onChange={(event) => onChange({ error_strategy: event.target.value })}
        className={INPUT_CLASS}
      >
        <option value="terminate">{t("form.errorTerminate")}</option>
        <option value="continue">{t("form.errorContinue")}</option>
      </select>
    </div>
  );
}

function ConfigFieldsLoop({ config, onChange, ...variableContext }: FieldsProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex flex-col gap-3">
      <label className={LABEL_CLASS}>{t("form.maxLoops")}</label>
      <input
        type="number"
        min={1}
        max={1000}
        value={Number(config.max_loops ?? 10)}
        onChange={(event) => onChange({ max_loops: Number(event.target.value) })}
        className={INPUT_CLASS}
      />
      <ConfigFieldsCondition
        config={{
          logical_operator: config.logical_operator,
          conditions: config.break_conditions,
          max_passes: config.max_loops,
        }}
        onChange={(patch) =>
          onChange({
            ...(patch.logical_operator !== undefined
              ? { logical_operator: patch.logical_operator }
              : {}),
            ...(patch.conditions !== undefined ? { break_conditions: patch.conditions } : {}),
          })
        }
        variableContext={variableContext}
      />
    </div>
  );
}

const FIELDS_BY_TYPE: Record<string, (props: FieldsProps) => React.JSX.Element> = {
  text_input: ConfigFieldsTextInput,
  llm: ({ config, onChange, ...variableContext }) => (
    <ConfigFieldsLlm config={config} onChange={onChange} variableContext={variableContext} />
  ),
  condition: ({ config, onChange, ...variableContext }) => (
    <ConfigFieldsCondition config={config} onChange={onChange} variableContext={variableContext} />
  ),
  human_review: ConfigFieldsHumanReview,
  script: ConfigFieldsScript,
  agent: ConfigFieldsAgent,
  notify: ConfigFieldsNotify,
  remote: ConfigFieldsRemote,
  delay: ConfigFieldsDelay,
  code: ConfigFieldsCode,
  template: ConfigFieldsTemplate,
  variable_aggregator: ConfigFieldsAggregator,
  http_request: ConfigFieldsHttp,
  iteration: ConfigFieldsIteration,
  loop: ConfigFieldsLoop,
  image_gen: ({ config, onChange, ...variableContext }) => (
    <ConfigFieldsMediaGenerate
      nodeType="image_gen"
      config={config}
      onChange={onChange}
      {...variableContext}
    />
  ),
  video_gen: ({ config, onChange, ...variableContext }) => (
    <ConfigFieldsMediaGenerate
      nodeType="video_gen"
      config={config}
      onChange={onChange}
      {...variableContext}
    />
  ),
};

/** 面板页签：配置之外补上端口契约、本轮实跑 I/O 与该节点日志。 */
type PanelTab = "config" | "ports" | "output" | "logs";

const PANEL_TABS: { key: PanelTab; labelKey: string }[] = [
  { key: "config", labelKey: "panel.tabConfig" },
  { key: "ports", labelKey: "panel.tabPorts" },
  { key: "output", labelKey: "panel.tabOutput" },
  { key: "logs", labelKey: "panel.tabLogs" },
];

export function TaskNodeConfigPanel({
  node,
  nodes,
  edges,
  onConfigChange,
  onClose,
  onEditSubgraph,
  onDelete,
}: {
  node: Node<WorkflowNodeData>;
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
  onConfigChange: (nodeId: string, patch: Record<string, unknown>) => void;
  onClose: () => void;
  onEditSubgraph?: (nodeId: string) => void;
  onDelete?: (nodeId: string) => void;
}) {
  const { t } = useTranslation("tasks");
  const Fields = FIELDS_BY_TYPE[node.data.nodeType];
  const [tab, setTab] = useState<PanelTab>("config");

  return (
    <div className="w-80 shrink-0 overflow-y-auto border-l border-line bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="min-w-0">
          <p className="truncate text-body font-medium text-fg">
            {taskNodeLabel(node.data.nodeType)}
          </p>
          <p className="truncate text-micro text-fg-subtle">{node.id}</p>
        </div>
        <div className="flex items-center gap-1">
          {onDelete && (
            <button
              type="button"
              onClick={() => onDelete(node.id)}
              className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-red-500/10 hover:text-danger"
              title={t("action.delete")}
              aria-label={t("action.delete")}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            onClick={onClose}
            className="p-1 rounded-md text-fg-subtle hover:text-fg hover:bg-surface-hover transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      </div>
      <div className="mb-3 flex items-center gap-3 border-b border-line pb-1.5">
        {PANEL_TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`text-caption transition-colors ${
              tab === item.key ? "font-medium text-info" : "text-fg-muted hover:text-fg-secondary"
            }`}
          >
            {t(item.labelKey)}
          </button>
        ))}
      </div>

      {tab === "ports" && <NodePortsTab data={node.data} />}
      {tab === "output" && <NodeIoTab data={node.data} />}
      {tab === "logs" && <NodeLogsTab nodeId={node.id} />}
      {tab === "config" &&
        (Fields ? (
          <div className="flex flex-col gap-4">
            <Fields
              config={node.data.config}
              onChange={(patch) => onConfigChange(node.id, patch)}
              nodeId={node.id}
              nodes={nodes}
              edges={edges}
            />
            {(node.data.nodeType === "iteration" || node.data.nodeType === "loop") &&
              onEditSubgraph && (
                <button
                  type="button"
                  onClick={() => onEditSubgraph(node.id)}
                  className="flex items-center justify-center gap-2 rounded-lg border border-line px-3 py-2 text-caption text-fg hover:bg-surface-hover"
                >
                  <ExternalLink size={14} />
                  {t("graph.editSubgraph")}
                </button>
              )}
          </div>
        ) : (
          <p className="text-caption text-fg-subtle">{t("graph.noConfig")}</p>
        ))}
    </div>
  );
}
