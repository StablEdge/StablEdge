import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { WorkerExecutionPolicy } from "../../platform/pluginWorkers";
import { AlertTriangle, Check, ChevronRight, ShieldAlert } from "../../shared/ui/icons";
import { ModalShell } from "../../shared/ui/ModalShell";
import { useYieldPluginWindowTopmost } from "../../shared/hooks/useYieldPluginWindowTopmost";
import { pendingWorkerIds } from "./pendingPolicy";

/** 弹窗里展示的插件身份；调用方知道插件详情时给，不给就只显示插件 id。 */
export interface PolicyGrantSubject {
  /** 当前语言下的显示名。 */
  name: string;
  /** 插件图标（调用方渲染好的节点）。 */
  icon?: ReactNode;
  /** 来源无法核实：非内置且未签名。为 true 时才显示「未签名」提示。 */
  unverified: boolean;
}

export interface PendingPolicy {
  pluginId: string;
  workerId: string;
  policy: WorkerExecutionPolicy;
  subject?: PolicyGrantSubject;
  /**
   * 一次授权的全部 Worker（含 `workerId`）。同一插件有多个 Worker 声明本电脑模式时，
   * 界面上合成一条「允许操作这台电脑」，一起授；不给就只有 `workerId` 一个。
   */
  workerIds?: readonly string[];
}

const WORKER_ID_SEPARATOR = ", ";

/** 本电脑模式授权后会发生的事，逐条短句展示。 */
const UNRESTRICTED_EFFECT_KEYS = [
  "pluginWorkers.policy.unrestrictedEffectFiles",
  "pluginWorkers.policy.unrestrictedEffectNetwork",
  "pluginWorkers.policy.unrestrictedEffectLimits",
] as const;

const ICON_SIZE = 16;
const FALLBACK_ICON_SIZE = 20;

const CHECKBOX_CLASS =
  "peer h-4 w-4 cursor-pointer appearance-none rounded border border-fg-subtle bg-surface transition-colors checked:border-brand-500 checked:bg-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 disabled:cursor-not-allowed";

const CONFIRM_BASE_CLASS =
  "rounded-button px-4 py-2 text-body font-medium transition-colors disabled:cursor-not-allowed";
/** 未勾选时整颗按钮退成中性灰，一眼看出还不能点；勾上才变实色。 */
const CONFIRM_BLOCKED_CLASS = "bg-surface-active text-fg-subtle";
const CONFIRM_DANGER_CLASS = "bg-danger text-on-danger hover:opacity-90";
const CONFIRM_PRIMARY_CLASS = "bg-brand-500 text-on-accent hover:bg-brand-600";

function AcknowledgementCheckbox({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 text-caption text-fg"
    >
      <span className="relative mt-0.5 flex h-4 w-4 shrink-0">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          // 先取值：更新函数可能延后执行，那时受控复选框已被 React 还原成旧值。
          onChange={(event) => onChange(event.target.checked)}
          className={CHECKBOX_CLASS}
        />
        <Check
          size={12}
          strokeWidth={3}
          aria-hidden
          className="pointer-events-none absolute inset-0 m-auto hidden text-on-accent peer-checked:block"
        />
      </span>
      <AlertTriangle size={ICON_SIZE} aria-hidden className="mt-0.5 shrink-0 text-warning" />
      <span>{label}</span>
    </label>
  );
}

function SubjectBlock({ pending, runMode }: { pending: PendingPolicy; runMode: ReactNode }) {
  const { t } = useTranslation("workspace");
  const name = pending.subject?.name || pending.pluginId;
  return (
    <div className="rounded-xl border border-line bg-surface-elevated p-4">
      <div className="flex items-center gap-3">
        {pending.subject?.icon ?? (
          <span
            aria-hidden
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-active text-fg-subtle"
          >
            <ShieldAlert size={FALLBACK_ICON_SIZE} />
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-body font-medium text-fg">{name}</p>
          <p className="text-caption text-fg-muted">{runMode}</p>
        </div>
      </div>
      {/* 内部 id 是排错用的，收进详情，不和显示名抢位置。 */}
      <details className="group mt-3 text-micro text-fg-subtle">
        <summary className="flex cursor-pointer list-none items-center gap-1 hover:text-fg-muted">
          <ChevronRight
            size={12}
            aria-hidden
            className="transition-transform group-open:rotate-90"
          />
          {t("pluginWorkers.policy.technicalDetails")}
        </summary>
        <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 pl-4">
          <dt>{t("pluginWorkers.policy.pluginIdLabel")}</dt>
          <dd className="break-all font-mono">{pending.pluginId}</dd>
          <dt>{t("pluginWorkers.worker")}</dt>
          <dd className="break-all font-mono">
            {pendingWorkerIds(pending).join(WORKER_ID_SEPARATOR)}
          </dd>
          <dt>{t("pluginWorkers.policy.policyLabel")}</dt>
          <dd className="break-all font-mono">{pending.policy}</dd>
        </dl>
      </details>
    </div>
  );
}

/** 授予 trusted 或本电脑模式前的确认：两者都要求勾选，本电脑模式按危险操作展示。 */
export function WorkerPolicyGrantDialog({
  pending,
  confirming,
  onCancel,
  onConfirm,
}: {
  pending: PendingPolicy;
  confirming: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("workspace");
  // 勾选记在当次询问上：连续问同一插件的几个 Worker 时弹窗可能不卸载，上一个的勾不能带到下一个。
  const askKey = `${pending.pluginId}\u0000${pendingWorkerIds(pending).join("\u0001")}\u0000${pending.policy}`;
  const [acknowledgedKey, setAcknowledgedKey] = useState<string | null>(null);
  const acknowledged = acknowledgedKey === askKey;
  useYieldPluginWindowTopmost();
  const unrestricted = pending.policy === "unrestricted";
  const blocked = !acknowledged || confirming;
  const confirmToneClass = unrestricted ? CONFIRM_DANGER_CLASS : CONFIRM_PRIMARY_CLASS;
  // 没给插件身份时无从判断签名，按无法核实处理。
  const unverified = pending.subject?.unverified ?? true;

  return (
    <ModalShell
      title={
        unrestricted
          ? pending.subject
            ? t("pluginWorkers.policy.unrestrictedTitleNamed", { name: pending.subject.name })
            : t("pluginWorkers.policy.unrestrictedTitle")
          : t("pluginWorkers.policy.trustedTitle")
      }
      onClose={onCancel}
      maxWidthClass="max-w-lg"
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            disabled={confirming}
            className="rounded-button px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            {t("pluginWorkers.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={blocked}
            className={`${CONFIRM_BASE_CLASS} ${acknowledged ? confirmToneClass : CONFIRM_BLOCKED_CLASS}`}
          >
            {t(unrestricted ? "pluginWorkers.policy.grantAndRun" : "pluginWorkers.policy.grant")}
          </button>
        </>
      }
    >
      <SubjectBlock
        pending={pending}
        runMode={
          // 本电脑模式面向普通用户：只说「将允许它直接操作这台电脑」，不出现沙箱、策略这类词。
          unrestricted ? (
            t("pluginWorkers.policy.runModeUnrestricted")
          ) : (
            <>
              {t("pluginWorkers.policy.runModeLabel")}
              <span className="font-medium text-fg">
                {t("pluginWorkers.policy.runModeTrusted")}
              </span>
            </>
          )
        }
      />
      {unrestricted ? (
        <div className="mt-4 text-caption text-fg-muted">
          <p className="font-medium text-fg">
            {t("pluginWorkers.policy.unrestrictedEffectsTitle")}
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {UNRESTRICTED_EFFECT_KEYS.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
          {unverified && (
            <p className="mt-3 flex items-start gap-2 text-danger">
              <ShieldAlert size={ICON_SIZE} aria-hidden className="mt-px shrink-0" />
              <span>{t("pluginWorkers.policy.unsignedWarning")}</span>
            </p>
          )}
        </div>
      ) : (
        <p className="mt-4 text-caption text-fg-muted">
          {t("pluginWorkers.policy.trustedDescription")}
        </p>
      )}
      <AcknowledgementCheckbox
        checked={acknowledged}
        disabled={confirming}
        label={t(
          unrestricted
            ? "pluginWorkers.policy.unrestrictedAcknowledgementPlugin"
            : "pluginWorkers.policy.trustedAcknowledgement",
        )}
        onChange={(checked) => setAcknowledgedKey(checked ? askKey : null)}
      />
    </ModalShell>
  );
}
