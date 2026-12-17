/**
 * 安装审批卡载荷（SSE `tool_permission_request.tool_input`，kind=`ability_install`，见 sidecar
 * `app/install_approval/payload.py`）。外部数据按 unknown 缩窄；缺必要字段返回 null，
 * 由通用确认卡兜底。env 只有变量名：载荷里就算混进了别的字段也不读。
 *
 * 可选的 `session_origin`（Q359，sidecar 按宿主判定写入）与 Skill 卡同一套解析：缺失或
 * 宿主说不是外部时为 null，形状不对按外部标注（fail closed）；它不影响卡片能不能解析。
 */
import {
  parseSessionOrigin,
  type SessionOrigin,
} from "../../../components/Chat/chatCards/sessionOrigin";
import {
  INSTALL_SOURCES,
  INSTALL_SUBJECTS,
  KEY_ARGS,
  KEY_COMMAND,
  KEY_ENV_NAMES,
  KEY_ITEMS,
  KEY_NAME,
  KEY_PREVIEW_TOKEN,
  KEY_RISK,
  KEY_SOURCE,
  KEY_SUBJECT,
  type InstallSource,
  type InstallSubject,
} from "./constants";

export interface InstallApprovalItem {
  name: string;
  command: string;
  args: string[];
  envNames: string[];
  source: InstallSource;
  risk: string[];
}

export interface InstallApprovalPayload {
  subject: InstallSubject;
  previewToken: string;
  items: InstallApprovalItem[];
  /** 外部任务会话发起时的标注；本人会话为 null。 */
  sessionOrigin: SessionOrigin | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function isSubject(value: unknown): value is InstallSubject {
  return (INSTALL_SUBJECTS as readonly unknown[]).includes(value);
}

function isSource(value: unknown): value is InstallSource {
  return (INSTALL_SOURCES as readonly unknown[]).includes(value);
}

function parseItem(value: unknown): InstallApprovalItem | null {
  const record = asRecord(value);
  if (!record) return null;
  const name = str(record[KEY_NAME]);
  const command = str(record[KEY_COMMAND]);
  const source = record[KEY_SOURCE];
  if (!name || !command || !isSource(source)) return null;
  return {
    name,
    command,
    args: strings(record[KEY_ARGS]),
    envNames: strings(record[KEY_ENV_NAMES]),
    source,
    risk: strings(record[KEY_RISK]),
  };
}

export function parseInstallApproval(value: unknown): InstallApprovalPayload | null {
  const record = asRecord(value);
  if (!record) return null;
  const subject = record[KEY_SUBJECT];
  const previewToken = str(record[KEY_PREVIEW_TOKEN]);
  const rawItems = record[KEY_ITEMS];
  if (!isSubject(subject) || !previewToken || !Array.isArray(rawItems)) return null;
  const items = rawItems
    .map(parseItem)
    .filter((item): item is InstallApprovalItem => item !== null);
  // 任一条目不完整就整卡退回通用卡：宁可多显示原始参数，也不能漏掉要装的东西。
  if (items.length === 0 || items.length !== rawItems.length) return null;
  return { subject, previewToken, items, sessionOrigin: parseSessionOrigin(record) };
}
