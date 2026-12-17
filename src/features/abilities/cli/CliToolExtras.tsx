import { useTranslation } from "react-i18next";
import { isNpxCliTool } from "./cliAvailability";
import { CLI_MONO_LINE_CLASS, CLI_TEXT_LINE_CLASS } from "./constants";

export interface CliNpxRegistrationProps {
  npxSpec?: string | null;
  npxIgnoreScripts?: boolean | null;
}

/**
 * CLI 卡片（CLI 页签与「全部」共用）：npx 条目的登记信息（包写法、是否运行安装脚本），只读。
 * 普通条目不渲染。展示的是「登记了什么」，Agent 实际的调用方式见 {@link CliInvocation}。
 */
export function CliNpxRegistration({ npxSpec, npxIgnoreScripts }: CliNpxRegistrationProps) {
  const { t } = useTranslation("skills");
  if (!isNpxCliTool({ npxSpec })) return null;
  return (
    <>
      <p
        data-testid="cli-card-npx-spec"
        className={CLI_MONO_LINE_CLASS}
        title={npxSpec ?? undefined}
      >
        {t("cli.npx.cardSpec", { spec: npxSpec })}
      </p>
      <p data-testid="cli-card-npx-scripts" className={CLI_TEXT_LINE_CLASS}>
        {npxIgnoreScripts === false ? t("cli.npx.scriptsOn") : t("cli.npx.scriptsOff")}
      </p>
    </>
  );
}

export interface CliLegacyLocationProps {
  /** 宿主按资源目录判定：登记路径在安装目录的内置运行时（node / python / git）里。 */
  inBundledRuntime?: boolean;
}

/**
 * CLI 页卡片：装在内置运行时里的条目（旧版 cli_install 装进了内置 node）。应用升级或重装会覆盖那个目录，
 * 提示用户重新安装到新位置；重新安装后宿主改登记到 `runtime/npm-global`，这行随之消失。
 */
export function CliLegacyLocation({ inBundledRuntime }: CliLegacyLocationProps) {
  const { t } = useTranslation("skills");
  if (inBundledRuntime !== true) return null;
  return (
    <p data-testid="cli-card-legacy-location" className="text-micro text-warning">
      {t("cli.card.legacyLocation")}
    </p>
  );
}

export interface CliInvocationProps {
  name: string;
  /** 宿主给出的调用命令，原样展示，前端不拼。 */
  invocation?: string | null;
}

/**
 * Agent 实际会用的调用方式，原样展示宿主 `cli_list_available` 的 `invocation`（npx 条目由宿主给出
 * 完整命令，前端不拼）。调用命令就是条目名本身时（普通条目）不重复显示。
 * 「全部」按方案 B 改用 `CliToolCard` 后暂无调用方，留给以后的 CLI 详情弹窗（计划 0.4.7）。
 */
export function CliInvocation({ name, invocation }: CliInvocationProps) {
  const { t } = useTranslation("skills");
  const showCommand =
    typeof invocation === "string" && invocation.length > 0 && invocation !== name;
  if (!showCommand) return null;
  return (
    <p data-testid="cli-card-invocation" className={CLI_MONO_LINE_CLASS} title={invocation}>
      {t("cli.invocation.command", { command: invocation })}
    </p>
  );
}
