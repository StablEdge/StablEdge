/**
 * 手动运行（方案 §4.3 / §5）：打开即做运行前检查（宿主按本地 git 状态算），
 * 按 CI 里声明的 inputs 生成表单；有阻断项不能运行，有警告项需勾选确认（`acknowledged`）。
 * 运行成功后宿主登记跟踪，若已拿到运行就直接打开运行详情标签。
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CicdInput, CicdPreflight } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { FIELD_SELECT_CLASS, FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import type { GitNotice } from "../git-actions/gitActionsNotice";
import { checkInputs, cicdErrorNotice, initialInputValues, preflightVerdict } from "./cicdLogic";
import { openCicdRunTab } from "./cicdRunTab";
import { useCicdStore, type CicdRunDialog as DialogState } from "./cicdStore";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";

export function CicdRunDialog() {
  const dialog = useCicdStore((s) => s.runDialog);
  if (!dialog) return null;
  return <RunForm key={`${dialog.root}|${dialog.workflow.id}`} dialog={dialog} />;
}

function RunForm({ dialog }: { dialog: DialogState }) {
  const { t } = useTranslation("workspace");
  const { root, workflow } = dialog;
  const [branch, setBranch] = useState(dialog.branch ?? "");
  /** 做过运行前检查的分支：分支输入框失焦时才重新检查，避免每敲一个字问一次宿主。 */
  const [checkedBranch, setCheckedBranch] = useState(dialog.branch ?? "");
  const [values, setValues] = useState(() => initialInputValues(workflow.inputs));
  const [preflight, setPreflight] = useState<CicdPreflight | null>(null);
  const [checking, setChecking] = useState(true);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<GitNotice | null>(null);
  const close = () => useCicdStore.getState().closeRunDialog();

  useEffect(() => {
    let alive = true;
    setChecking(true);
    invokeCmd(CMD.CICD_PREFLIGHT, {
      rootPath: root,
      workflowId: workflow.id,
      branch: checkedBranch.trim() || null,
    })
      .then((result) => alive && setPreflight(result))
      .catch((e: unknown) => alive && setError(cicdErrorNotice(e)))
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  }, [root, workflow.id, checkedBranch]);

  const verdict = preflightVerdict(preflight);
  const inputs = useMemo(() => checkInputs(workflow.inputs, values), [workflow.inputs, values]);
  const invalid = inputs.missing.length > 0 || inputs.invalid.length > 0;
  const canRun =
    !busy &&
    !checking &&
    !!branch.trim() &&
    branch === checkedBranch &&
    !verdict.blocked &&
    (!verdict.needsAck || ack) &&
    !invalid;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await invokeCmd(CMD.CICD_DISPATCH, {
        rootPath: root,
        workflowId: workflow.id,
        branch: branch.trim(),
        inputs: inputs.values,
        acknowledged: ack,
      });
      close();
      if (result.run) openCicdRunTab(root, result.run);
    } catch (e) {
      setError(cicdErrorNotice(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppModal variant="form" onClose={close}>
      <AppModalHeader title={t("cicd.run.title", { name: workflow.alias ?? workflow.name })} />
      <AppModalBody className="space-y-3">
        <label className="block space-y-1">
          <span className="text-caption text-fg-subtle">{t("cicd.run.branch")}</span>
          <input
            data-testid="cicd-run-branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            onBlur={() => setCheckedBranch(branch)}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        </label>
        {workflow.specInputs ? (
          <p className="text-caption text-fg-muted">{t("cicd.run.specInputs")}</p>
        ) : null}
        {workflow.inputs.map((input) => (
          <InputField
            key={input.name}
            input={input}
            value={values[input.name] ?? ""}
            missing={inputs.missing.includes(input.name) || inputs.invalid.includes(input.name)}
            onChange={(value) => setValues((prev) => ({ ...prev, [input.name]: value }))}
          />
        ))}
        <div data-testid="cicd-preflight" className="space-y-1">
          {checking ? (
            <p className="flex items-center gap-1 text-caption text-fg-muted">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              {t("cicd.run.checking")}
            </p>
          ) : (
            (preflight?.checks ?? []).map((check) => (
              <InlineAlert
                key={check.kind}
                tone={
                  check.level === "block" ? "danger" : check.level === "warn" ? "warning" : "info"
                }
              >
                {t(`cicd.precheck.${check.kind}`, { count: check.count ?? 0 })}
              </InlineAlert>
            ))
          )}
          {verdict.needsAck && !verdict.blocked ? (
            <label className="flex items-center gap-2 text-caption text-fg-secondary">
              <input
                type="checkbox"
                data-testid="cicd-run-ack"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
              />
              {t("cicd.run.acknowledge")}
            </label>
          ) : null}
        </div>
        {error ? (
          <InlineAlert tone="danger">
            <span title={error.detail}>{t(error.key, error.params)}</span>
          </InlineAlert>
        ) : null}
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          className={`${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`}
          onClick={close}
        >
          {t("gitActions.cancel")}
        </button>
        <button
          type="button"
          data-testid="cicd-run-submit"
          disabled={!canRun}
          onClick={() => void submit()}
          className={`${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`}
        >
          {busy ? <Loader2 size={12} className="mr-1 inline animate-spin" /> : null}
          {t("cicd.run.submit")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}

function InputField({
  input,
  value,
  missing,
  onChange,
}: {
  input: CicdInput;
  value: string;
  missing: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("workspace");
  const label = (
    <span className="block text-caption text-fg-subtle">
      {input.name}
      {input.required ? <span className="text-danger"> *</span> : null}
      {input.description ? <span className="ml-1 text-fg-muted">{input.description}</span> : null}
    </span>
  );
  if (input.kind === "boolean") {
    return (
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={value === "true"}
          onChange={(e) => onChange(e.target.checked ? "true" : "false")}
        />
        {label}
      </label>
    );
  }
  return (
    <label className="block space-y-1">
      {label}
      {input.options.length > 0 ? (
        <select
          data-testid={`cicd-input-${input.name}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={FIELD_SELECT_CLASS}
        >
          {input.required ? null : <option value="">{t("cicd.run.useDefault")}</option>}
          {input.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <input
          data-testid={`cicd-input-${input.name}`}
          value={value}
          inputMode={input.kind === "number" ? "decimal" : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={`${FIELD_TEXT_INPUT_CLASS} ${missing ? "border-danger" : ""}`}
        />
      )}
    </label>
  );
}
