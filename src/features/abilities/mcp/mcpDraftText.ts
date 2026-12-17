/**
 * 「添加」表单 → 导入文本。表单与粘贴 JSON 走同一条导入预览链路：明文密钥（含请求头值、
 * Bearer token）由宿主移入钥匙串，重名、不支持的字段也由宿主统一判定，前端不另做一套解析。
 *
 * 两栏凭据行的类型写进 `stabledge.credentials`（来源「手动填写」），宿主按它记元数据。
 */
import { IMPORT_JSON_ROOT_KEY, TRANSPORT_HTTP, TRANSPORT_SSE, TRANSPORT_STDIO } from "./constants";
import { CREDENTIAL_SOURCE, SE_FIELD_CREDENTIALS } from "./constantsCredentials";
import {
  IMPORT_KEY_STABLEDGE,
  SE_FIELD_ALLOW_PRIVATE_NETWORK,
  SE_FIELD_NO_SYSTEM_PROXY,
} from "./constantsRemote";
import {
  assembleValue,
  credentialRowsProblem,
  filledRows,
  rowKey,
  type McpCredentialRow,
} from "./mcpCredentialModel";

export type McpFormTransport =
  | typeof TRANSPORT_STDIO
  | typeof TRANSPORT_HTTP
  | typeof TRANSPORT_SSE;

export interface McpAddForm {
  name: string;
  transport: McpFormTransport;
  command: string;
  /** 每行一个参数（参数里可以有空格，所以不按空格切）。 */
  args: string;
  cwd: string;
  /** 每行 `KEY=VALUE`（非密钥的环境变量）。 */
  env: string;
  url: string;
  /** 两栏凭据：远程是请求头（含 Bearer），本地是环境变量密钥。切换传输时清空。 */
  credentials: McpCredentialRow[];
  noSystemProxy: boolean;
  allowPrivateNetwork: boolean;
}

export const EMPTY_ADD_FORM: McpAddForm = {
  name: "",
  transport: TRANSPORT_STDIO,
  command: "",
  args: "",
  cwd: "",
  env: "",
  url: "",
  credentials: [],
  noSystemProxy: false,
  allowPrivateNetwork: false,
};

const ENV_SEPARATOR = "=";

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function pairs(text: string, separator: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines(text)) {
    const at = line.indexOf(separator);
    if (at <= 0) continue;
    out[line.slice(0, at).trim()] = line.slice(at + separator.length).trim();
  }
  return out;
}

/** 名和值都填了的凭据行 → `{名: 值}`；Bearer 行组装成 `Bearer <令牌>`。 */
export function credentialValuesOf(form: McpAddForm): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of filledRows(form.credentials)) {
    out[row.name.trim()] = assembleValue(row.kind, row.value);
  }
  return out;
}

/** `stabledge.credentials`：对外键 → 用户选的类型，来源为手动填写。 */
function credentialMetaOf(form: McpAddForm): Record<string, { kind: string; source: string }> {
  const out: Record<string, { kind: string; source: string }> = {};
  for (const row of filledRows(form.credentials)) {
    out[rowKey(row, form.transport)] = { kind: row.kind, source: CREDENTIAL_SOURCE.MANUAL };
  }
  return out;
}

/** 传输变了就清空凭据行：请求头与环境变量密钥不能互换。 */
export function nextForm(prev: McpAddForm, next: McpAddForm): McpAddForm {
  return prev.transport === next.transport ? next : { ...next, credentials: [] };
}

export function formIsComplete(form: McpAddForm): boolean {
  if (!form.name.trim()) return false;
  if (credentialRowsProblem(form.credentials, form.transport)) return false;
  return form.transport === TRANSPORT_STDIO
    ? Boolean(form.command.trim())
    : Boolean(form.url.trim());
}

function stabledgeFields(form: McpAddForm): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (form.transport !== TRANSPORT_STDIO) {
    if (form.noSystemProxy) fields[SE_FIELD_NO_SYSTEM_PROXY] = true;
    if (form.allowPrivateNetwork) fields[SE_FIELD_ALLOW_PRIVATE_NETWORK] = true;
  }
  const meta = credentialMetaOf(form);
  if (Object.keys(meta).length) fields[SE_FIELD_CREDENTIALS] = meta;
  return fields;
}

export function formToImportText(form: McpAddForm): string {
  const se = stabledgeFields(form);
  const extension = Object.keys(se).length ? { [IMPORT_KEY_STABLEDGE]: se } : {};
  const server: Record<string, unknown> =
    form.transport === TRANSPORT_STDIO
      ? {
          type: TRANSPORT_STDIO,
          command: form.command.trim(),
          args: lines(form.args),
          ...(form.cwd.trim() ? { cwd: form.cwd.trim() } : {}),
          env: { ...pairs(form.env, ENV_SEPARATOR), ...credentialValuesOf(form) },
          ...extension,
        }
      : {
          type: form.transport,
          url: form.url.trim(),
          headers: credentialValuesOf(form),
          ...extension,
        };
  return JSON.stringify({ [IMPORT_JSON_ROOT_KEY]: { [form.name.trim()]: server } }, null, 2);
}
