import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CHAT_INSET_CLASS } from "../../../features/chat/surface/chatSurfaceStyles";
import {
  isShellExecuteApproval,
  isSkillInstallApproval,
  skillScriptOf,
  type ApprovalCardInput,
} from "./approvalInput";

/** 参数原文的截断长度：技能安装要看全清单，给得多；其余只露个开头。 */
const SKILL_INSTALL_INPUT_MAX = 8_000;
const INPUT_MAX = 200;

/** 技能脚本确认卡的正文：哪个技能、哪个脚本、什么运行时、多久超时、能联哪些网。 */
export function SkillScriptApprovalBody({ input }: { input: ApprovalCardInput }) {
  const { t } = useTranslation("chat");
  const payload = skillScriptOf(input);
  if (!payload) return null;
  return (
    <div className="grid gap-1 px-4 py-2 text-caption text-fg-subtle">
      <div>
        {t("permission.skillScript.skill")}:{" "}
        <span className="font-mono text-fg-secondary">{payload.skillName}</span>
      </div>
      <div>
        {t("permission.skillScript.path")}:{" "}
        <span className="font-mono text-fg-secondary">{payload.path}</span>
      </div>
      <div>
        {t("permission.skillScript.runtime")}: {payload.runtime}
      </div>
      <div>{t("permission.skillScript.timeout", { seconds: payload.timeoutSeconds })}</div>
      <div>
        {t("permission.skillScript.network")}: {t("permission.skillScript.networkAny")}
        {payload.networkHosts.length > 0 &&
          ` (${t(
            payload.networkSource === "declared"
              ? "permission.skillScript.networkDeclared"
              : "permission.skillScript.networkExplicit",
          )}: ${payload.networkHosts.join(", ")})`}
      </div>
      <div>{t("permission.skillScript.localServicesRisk")}</div>
      {payload.argv.length > 0 && (
        <div>
          {t("permission.skillScript.argv")}:{" "}
          <span className="font-mono text-fg-secondary">{JSON.stringify(payload.argv)}</span>
        </div>
      )}
    </div>
  );
}

/** 没有专门正文的卡（命令、技能、其他工具）：折叠着的命令 / 参数原文。 */
export function ToolInputBody({ input }: { input: ApprovalCardInput }) {
  const { t } = useTranslation("chat");
  const [showInput, setShowInput] = useState(false);
  const isShellExecute = isShellExecuteApproval(input);
  const isSkillInstall = isSkillInstallApproval(input);
  const { toolInput } = input;
  const inputSummary = useMemo(() => {
    if (isShellExecute && typeof toolInput.command === "string") {
      return toolInput.command;
    }
    try {
      const str = JSON.stringify(toolInput, null, 2);
      const maxLength = isSkillInstall ? SKILL_INSTALL_INPUT_MAX : INPUT_MAX;
      return str.length > maxLength ? str.slice(0, maxLength) + "…" : str;
    } catch {
      return String(toolInput);
    }
  }, [isShellExecute, isSkillInstall, toolInput]);
  if (!inputSummary) return null;
  return (
    <div className="px-4 pb-2">
      <button
        onClick={() => setShowInput((v) => !v)}
        className="text-micro text-fg-muted hover:text-fg-secondary hover:underline"
      >
        {showInput
          ? t("permission.hideParams")
          : isShellExecute
            ? t("permission.viewCommand")
            : t("permission.viewParams")}
      </button>
      {showInput && (
        <pre
          className={`${CHAT_INSET_CLASS} mt-1 max-h-32 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-caption text-fg-secondary`}
        >
          {inputSummary}
        </pre>
      )}
    </div>
  );
}
