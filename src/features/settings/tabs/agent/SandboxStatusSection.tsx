/**
 * 设置 › 高级与诊断 › 沙箱状态：Skill 脚本和插件进程用的沙箱现在能不能用，不能用时为什么、怎么修。
 *
 * 只有 Linux 有这一页（`hostPages.ts`）。数据来自宿主的状态报告（`platform/sandboxStatus.ts`），
 * 每查一次宿主都重新探测一遍，所以修好以后点「重新检查」就能看到结果，不用重启应用。
 * 报告只用于展示：这里不开关任何东西，脚本和插件能不能跑由宿主的执行路径决定。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "../../../../shared/ui/icons";
import { logger } from "../../../../platform/log";
import { querySandboxStatus, type SandboxStatus } from "../../../../platform/sandboxStatus";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import {
  appArmorFix,
  COPIED_HINT_MS,
  COPY_ICON_SIZE,
  reasonTextKey,
  SANDBOX_STATUS_KEYS as KEYS,
  SYSTEM_NOT_APPLICABLE,
  SYSTEM_UNVERIFIED,
} from "./sandboxStatusConstants";

type Phase = "checking" | "ready" | "failed";

/** 命令原文：等宽、可选中；长了先在空格处折行，单个路径比一行还长时才从中间断。 */
const COMMAND_CLASS = "select-text break-words font-mono text-caption font-normal text-fg";

function useSandboxStatus() {
  const [status, setStatus] = useState<SandboxStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("checking");
  const [round, setRound] = useState(0);

  useEffect(() => {
    let disposed = false;
    querySandboxStatus()
      .then((next) => {
        if (disposed) return;
        setStatus(next);
        setPhase("ready");
      })
      .catch((error: unknown) => {
        if (disposed) return;
        logger.warn("[sandbox-status] query failed", error);
        setPhase("failed");
      });
    return () => {
      disposed = true;
    };
  }, [round]);

  const recheck = () => {
    setPhase("checking");
    setRound((value) => value + 1);
  };
  return { status, phase, recheck };
}

function CommandRow({ command }: { command: string }) {
  const { t } = useTranslation("settings");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), COPIED_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = () => {
    navigator.clipboard
      .writeText(command)
      .then(() => setCopied(true))
      .catch((error: unknown) => logger.warn("[sandbox-status] copy command failed", error));
  };
  return (
    <SettingsControlRow title={<code className={COMMAND_CLASS}>{command}</code>}>
      <SettingsActionButton onClick={copy}>
        {copied ? <Check size={COPY_ICON_SIZE} /> : <Copy size={COPY_ICON_SIZE} />}
        {t(copied ? KEYS.copied : KEYS.copy)}
      </SettingsActionButton>
    </SettingsControlRow>
  );
}

/** AppArmor 不放行时的修复办法：一句说明，有命令的再逐条列出来。 */
function AppArmorFixRows({ advice }: { advice: string }) {
  const { t } = useTranslation("settings");
  const fix = appArmorFix(advice);
  if (!fix) return null;
  return (
    <>
      <SettingsControlRow
        title={t(KEYS.fixTitle)}
        description={t(fix.textKey)}
        hint={fix.commands.length > 0 ? t(KEYS.commandsHint) : undefined}
      >
        {null}
      </SettingsControlRow>
      {fix.commands.map((command) => (
        <CommandRow key={command} command={command} />
      ))}
    </>
  );
}

export function SandboxStatusSection() {
  const { t } = useTranslation("settings");
  const { status, phase, recheck } = useSandboxStatus();

  if (status?.system === SYSTEM_NOT_APPLICABLE) return null;

  // 正在查和没查到时不留着上一次的结果：留着会让人以为刚才那次检查的结论还是它。
  const shown = phase === "ready" ? status : null;
  const summary = (() => {
    if (phase === "failed") {
      return { title: t(KEYS.queryFailed), description: t(KEYS.queryFailedDesc) };
    }
    if (!shown) return { title: t(KEYS.checking) };
    if (shown.usable) return { title: t(KEYS.usable), description: t(KEYS.usableDesc) };
    return {
      title: t(KEYS.unusable),
      description: t(reasonTextKey(shown.reason ?? "")),
      hint: shown.reason ? t(KEYS.reasonCode, { code: shown.reason }) : undefined,
    };
  })();

  return (
    <SettingsSection title={t(KEYS.title)} description={t(KEYS.description)}>
      <SettingsControlRow {...summary}>
        <SettingsActionButton onClick={recheck} disabled={phase === "checking"}>
          {t(KEYS.recheck)}
        </SettingsActionButton>
      </SettingsControlRow>
      {shown?.system === SYSTEM_UNVERIFIED ? (
        <SettingsControlRow title={t(KEYS.unverified)} description={t(KEYS.unverifiedDesc)}>
          {null}
        </SettingsControlRow>
      ) : null}
      {shown?.apparmor ? <AppArmorFixRows advice={shown.apparmor.advice} /> : null}
    </SettingsSection>
  );
}
