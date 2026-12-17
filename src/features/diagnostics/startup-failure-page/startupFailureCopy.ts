import type { StartupFailure } from "../../../api/diagnostics";
import { ERROR_CODE } from "../../../platform/errorCodes";
import {
  ArrowUpCircle,
  CircleAlert,
  Database,
  FolderInput,
  LayoutTemplate,
  Puzzle,
  ShieldQuestion,
  type LucideIcon,
} from "../../../shared/ui/icons";

export type StartupFailureKind =
  | "pathMigration"
  | "uiPrefs"
  | "tooNew"
  | "unreadable"
  | "componentMissing"
  | "checkFailed"
  | "unknown";

const KIND_BY_CODE: Readonly<Record<string, StartupFailureKind>> = {
  [ERROR_CODE.SCOPE_PATH_MIGRATION_FAILED]: "pathMigration",
  [ERROR_CODE.UI_PREF_SCHEMA_MIGRATION_FAILED]: "uiPrefs",
  STORAGE_SCHEMA_TOO_NEW: "tooNew",
  STORAGE_FORMAT_TOO_NEW: "tooNew",
  STORAGE_SCHEMA_UNREADABLE: "unreadable",
  STORAGE_INTEGRITY_CHECK_FAILED: "unreadable",
  [ERROR_CODE.RESOURCE_SIDECAR_BINARY_MISSING]: "componentMissing",
  [ERROR_CODE.DIAGNOSTICS_OP_FAILED]: "checkFailed",
};

export function startupFailureKind(code: string): StartupFailureKind {
  return KIND_BY_CODE[code] ?? "unknown";
}

/** 语气只给图标着色，不铺整块底色。 */
export type StartupFailureTone = "neutral" | "warning" | "danger";

/** 主按钮：重新启动，或退出（组件缺失、数据版本过新时重启也不会自愈）。 */
export type StartupPrimaryAction = "relaunch" | "exit";

export interface KindCopy {
  /** 右栏顶上小字里的类别名（「启动未完成 · 界面偏好」）。 */
  label: string;
  title: string;
  summary: string;
  steps: readonly string[];
  tone: StartupFailureTone;
  icon: LucideIcon;
  primary: StartupPrimaryAction;
  /** 只有界面偏好升级失败才给「只重置界面偏好」（data-lifecycle §6.2：改名备份，不删除）。 */
  resetUiPrefs?: true;
  /** 主按钮是退出时，另给一个次按钮「重新启动」（恢复隔离文件之后再用）。 */
  secondaryRelaunch?: true;
}

/** `diagnostics` namespace 的 key；逐条写死，i18n key 检查才看得到。 */
export const STARTUP_FAILURE_COPY: Readonly<Record<StartupFailureKind, KindCopy>> = {
  pathMigration: {
    label: "startup.kind.pathMigration.label",
    title: "startup.kind.pathMigration.title",
    summary: "startup.kind.pathMigration.summary",
    steps: [
      "startup.kind.pathMigration.step1",
      "startup.kind.pathMigration.step2",
      "startup.kind.pathMigration.step3",
    ],
    tone: "warning",
    icon: FolderInput,
    primary: "relaunch",
  },
  uiPrefs: {
    label: "startup.kind.uiPrefs.label",
    title: "startup.kind.uiPrefs.title",
    summary: "startup.kind.uiPrefs.summary",
    steps: ["startup.kind.uiPrefs.step1", "startup.kind.uiPrefs.step2"],
    tone: "neutral",
    icon: LayoutTemplate,
    primary: "relaunch",
    resetUiPrefs: true,
  },
  tooNew: {
    label: "startup.kind.tooNew.label",
    title: "startup.kind.tooNew.title",
    summary: "startup.kind.tooNew.summary",
    steps: ["startup.kind.tooNew.step1", "startup.kind.tooNew.step2"],
    tone: "warning",
    icon: ArrowUpCircle,
    primary: "exit",
  },
  unreadable: {
    label: "startup.kind.unreadable.label",
    title: "startup.kind.unreadable.title",
    summary: "startup.kind.unreadable.summary",
    steps: ["startup.kind.unreadable.step1", "startup.kind.unreadable.step2"],
    tone: "danger",
    icon: Database,
    primary: "relaunch",
  },
  componentMissing: {
    label: "startup.kind.componentMissing.label",
    title: "startup.kind.componentMissing.title",
    summary: "startup.kind.componentMissing.summary",
    steps: ["startup.kind.componentMissing.step1", "startup.kind.componentMissing.step2"],
    tone: "warning",
    icon: Puzzle,
    primary: "exit",
    secondaryRelaunch: true,
  },
  checkFailed: {
    label: "startup.kind.checkFailed.label",
    title: "startup.kind.checkFailed.title",
    summary: "startup.kind.checkFailed.summary",
    steps: ["startup.kind.checkFailed.step1", "startup.kind.checkFailed.step2"],
    tone: "neutral",
    icon: ShieldQuestion,
    primary: "relaunch",
  },
  unknown: {
    label: "startup.kind.unknown.label",
    title: "startup.kind.unknown.title",
    summary: "startup.kind.unknown.summary",
    steps: ["startup.kind.unknown.step1", "startup.kind.unknown.step2"],
    tone: "neutral",
    icon: CircleAlert,
    primary: "relaunch",
  },
};

/** 语气对应的图标颜色。 */
export const STARTUP_TONE_CLASS: Readonly<Record<StartupFailureTone, string>> = {
  neutral: "text-fg-subtle",
  warning: "text-warning",
  danger: "text-danger",
};

/** 复制给技术支持的纯文本：错误码、版本、内部文档章节与原始 message。 */
export function startupSupportReport(failure: StartupFailure, version: string | null): string {
  return [
    `code: ${failure.code}`,
    `version: ${version ?? "unknown"}`,
    `playbook: ${failure.playbook_section ?? "-"}`,
    `message: ${failure.message}`,
  ].join("\n");
}
