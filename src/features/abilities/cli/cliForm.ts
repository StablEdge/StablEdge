import type { CliToolEntry, CliToolInput, CliToolPatch } from "../../../generated/commands";
import { isNpxCliTool } from "./cliAvailability";
import {
  CLI_ENV_NAME_PATTERN,
  CLI_ENV_NAME_SEPARATOR,
  CLI_NAME_PATTERN,
  CLI_NPX_IGNORE_SCRIPTS_DEFAULT,
  CLI_NPX_SPEC_PATTERN,
  CLI_SOURCE_KIND,
  type CliSourceKind,
} from "./constants";

/** 添加 / 编辑弹窗的表单值；密钥变量名在输入框里是一段文本，提交前再拆。 */
export interface CliToolForm {
  name: string;
  /** 来源：本机路径或 npx 包，二者互斥（W4a 契约 §2.1）。 */
  sourceKind: CliSourceKind;
  path: string;
  npxSpec: string;
  /** 「运行安装脚本」开关，默认关；提交时取反成 `npxIgnoreScripts`。 */
  runInstallScripts: boolean;
  summary: string;
  secretEnvNames: string;
}

/** 表单校验结果：`nameInvalid` 名称不合规，`npxSpecInvalid` npx 包写法不合规，`badEnvNames` 不合规的变量名（原样列出）。 */
export interface CliFormIssues {
  nameInvalid: boolean;
  npxSpecInvalid: boolean;
  badEnvNames: string[];
}

export const EMPTY_CLI_FORM: CliToolForm = {
  name: "",
  sourceKind: CLI_SOURCE_KIND.PATH,
  path: "",
  npxSpec: "",
  runInstallScripts: false,
  summary: "",
  secretEnvNames: "",
};

export function formFromTool(tool: CliToolEntry): CliToolForm {
  const npx = isNpxCliTool(tool);
  return {
    name: tool.name,
    sourceKind: npx ? CLI_SOURCE_KIND.NPX : CLI_SOURCE_KIND.PATH,
    // npx 条目的 path 是宿主填的 npx 路径，不是用户手填的，不回填。
    path: npx ? "" : (tool.path ?? ""),
    npxSpec: tool.npxSpec ?? "",
    // 以下字段在宿主带 `#[serde(default)]`，生成类型里是可选的，缺省时按宿主默认值回填。
    runInstallScripts: npx ? !(tool.npxIgnoreScripts ?? CLI_NPX_IGNORE_SCRIPTS_DEFAULT) : false,
    summary: tool.summary ?? "",
    secretEnvNames: (tool.secretEnvNames ?? []).join("\n"),
  };
}

/** 拆出变量名：按换行、空白、逗号分隔，去空、去重，保持输入顺序。 */
export function splitEnvNames(text: string): string[] {
  const names = text.split(CLI_ENV_NAME_SEPARATOR).filter((name) => name.length > 0);
  return [...new Set(names)];
}

export function isValidCliName(name: string): boolean {
  return CLI_NAME_PATTERN.test(name);
}

export function isValidEnvName(name: string): boolean {
  return CLI_ENV_NAME_PATTERN.test(name);
}

/** npx 包写法：`<包名>@<x.y.z[-pre]>`，见 `CLI_NPX_SPEC_PATTERN`。不做 trim，带空白即不合规。 */
export function isValidNpxSpec(spec: string): boolean {
  return CLI_NPX_SPEC_PATTERN.test(spec);
}

export function validateCliForm(form: CliToolForm): CliFormIssues {
  return {
    nameInvalid: !isValidCliName(form.name.trim()),
    npxSpecInvalid: form.sourceKind === CLI_SOURCE_KIND.NPX && !isValidNpxSpec(form.npxSpec),
    badEnvNames: splitEnvNames(form.secretEnvNames).filter((name) => !isValidEnvName(name)),
  };
}

export function hasFormIssues(issues: CliFormIssues): boolean {
  return issues.nameInvalid || issues.npxSpecInvalid || issues.badEnvNames.length > 0;
}

const optionalText = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

/** 新增时来源相关的三个字段：npx 时不提交 path，本机路径时不提交 npx 字段（二者互斥）。 */
function sourceFields(form: CliToolForm) {
  if (form.sourceKind === CLI_SOURCE_KIND.NPX) {
    return {
      path: null,
      npxSpec: form.npxSpec,
      npxIgnoreScripts: !form.runInstallScripts,
    };
  }
  return { path: optionalText(form.path), npxSpec: null, npxIgnoreScripts: null };
}

/** 手动添加：路径留空时宿主按名字去 PATH 里找（W4a 契约 §2）。 */
export function formToInput(form: CliToolForm): CliToolInput {
  return {
    name: form.name.trim(),
    ...sourceFields(form),
    summary: form.summary.trim(),
    secretEnvNames: splitEnvNames(form.secretEnvNames),
  };
}

/**
 * 编辑：名字是主键不能改，来源创建后也不能改（W4a 契约 §2.1），所以只提交条目当前来源下的字段；
 * 另一种来源的字段传 null，宿主按「不改」处理。用途说明和变量名按表单整体覆盖。
 * 本机路径条目的 path 按 core 语义提交：留空传 ""（清空，回到按名字在 PATH 里找），有值传 trim 后的值。
 */
export function formToPatch(form: CliToolForm): CliToolPatch {
  const common = {
    summary: form.summary.trim(),
    secretEnvNames: splitEnvNames(form.secretEnvNames),
  };
  if (form.sourceKind === CLI_SOURCE_KIND.NPX) {
    return {
      path: null,
      npxSpec: form.npxSpec,
      npxIgnoreScripts: !form.runInstallScripts,
      ...common,
    };
  }
  return { path: form.path.trim(), npxSpec: null, npxIgnoreScripts: null, ...common };
}
