/**
 * 两栏凭据行（名称 + 密钥）的数据与纯函数：添加表单、「密钥」页共用。
 *
 * 值只写：从宿主读回来的行 `value` 永远是空串，`set` 表示钥匙串里已有值；用户填了新值才
 * 覆盖。Bearer 类型名称固定为 `Authorization`，用户只填令牌，组装成 `Bearer <令牌>`。
 *
 * 客户端证书行（只在远程「密钥」页）没有值，只有文件路径：`certPath` / `keyPath` 为空表示不改；
 * 路径交给宿主读文件、算哈希，前端只显示文件名。
 */
import type { McpCredentialInput, McpSecretStatus } from "../../../generated/commands";
import {
  AUTHORIZATION_HEADER,
  BEARER_SCHEME_PREFIX,
  HEADER_SECRET_KEY_PREFIX,
} from "./constantsRemote";
import {
  CLIENT_CERT_KEY,
  CREDENTIAL_KIND,
  CREDENTIAL_SOURCE,
  credentialKindsFor,
  type McpCredentialKindValue,
  type McpCredentialSourceValue,
} from "./constantsCredentials";
import { TRANSPORT_STDIO } from "./constants";

export interface McpCredentialRow {
  /** 界面用的稳定 id（React key），不进宿主。 */
  id: string;
  /** 已保存条目的对外键（`API_KEY` / `header:authorization`）；新增行为 `null`。 */
  key: string | null;
  name: string;
  kind: McpCredentialKindValue;
  /** 只写；空串表示不改。 */
  value: string;
  /** 钥匙串里是否已有值。 */
  set: boolean;
  source: McpCredentialSourceValue;
  /** 客户端证书行：新选的证书 / 私钥文件绝对路径；空串表示不改。 */
  certPath: string;
  keyPath: string;
}

const PATH_SEPARATORS = /[\\/]/;
const CERT_NAME_SEPARATOR = " + ";

/** 路径里的文件名（界面只显示它，与宿主 `display_name` 一致）。 */
export function fileNameOf(path: string): string {
  return path.split(PATH_SEPARATORS).pop() ?? path;
}

export function isClientCertRow(row: McpCredentialRow): boolean {
  return row.kind === CREDENTIAL_KIND.CLIENT_CERT;
}

/** 选好证书 / 私钥文件：名称显示文件名；换证书时清掉之前选的私钥。 */
export function withCertFiles(
  row: McpCredentialRow,
  certPath: string,
  keyPath: string,
): McpCredentialRow {
  const name = keyPath
    ? `${fileNameOf(certPath)}${CERT_NAME_SEPARATOR}${fileNameOf(keyPath)}`
    : fileNameOf(certPath);
  return { ...row, certPath, keyPath, name };
}

let rowSeq = 0;
function nextRowId(): string {
  rowSeq += 1;
  return `cred-${rowSeq}`;
}

const NON_ALNUM = /[^A-Za-z0-9]/g;
const ENV_SLOT_FILLER = "_";
const AUTHORIZATION_SECRET_KEY = `${HEADER_SECRET_KEY_PREFIX}${AUTHORIZATION_HEADER.toLowerCase()}`;

/**
 * 新增行。远程：还没有 Authorization 行时默认「Bearer 令牌」（名称固定 Authorization），
 * 否则默认「自定义请求头」；本地默认「环境变量密钥」。
 */
export function newCredentialRow(
  transport: string,
  existing: readonly McpCredentialRow[] = [],
): McpCredentialRow {
  const [kind] = credentialKindsFor(transport);
  const base: McpCredentialRow = {
    id: nextRowId(),
    key: null,
    name: "",
    kind,
    value: "",
    set: false,
    source: CREDENTIAL_SOURCE.MANUAL,
    certPath: "",
    keyPath: "",
  };
  if (kind !== CREDENTIAL_KIND.BEARER) return base;
  const hasAuthorization = existing.some(
    (row) => rowKey(row, transport) === AUTHORIZATION_SECRET_KEY,
  );
  return hasAuthorization
    ? { ...base, kind: CREDENTIAL_KIND.HEADER }
    : withKind(base, CREDENTIAL_KIND.BEARER);
}

export function rowsFromStatus(items: readonly McpSecretStatus[]): McpCredentialRow[] {
  return items.map((item) => ({
    id: nextRowId(),
    key: item.key,
    name: item.name,
    kind: item.kind,
    value: "",
    set: item.set,
    source: item.source,
    certPath: "",
    keyPath: "",
  }));
}

function isHeaderKind(kind: McpCredentialKindValue, transport: string): boolean {
  if (kind === CREDENTIAL_KIND.API_KEY) return transport !== TRANSPORT_STDIO;
  return kind === CREDENTIAL_KIND.BEARER || kind === CREDENTIAL_KIND.HEADER;
}

/** 行的对外键：已保存的用宿主给的键；新增行按类型推出（与宿主 `key_for_new` 一致）。 */
export function rowKey(row: McpCredentialRow, transport: string): string {
  if (row.key) return row.key;
  if (isClientCertRow(row)) return CLIENT_CERT_KEY;
  const name = row.name.trim();
  return isHeaderKind(row.kind, transport)
    ? `${HEADER_SECRET_KEY_PREFIX}${name.toLowerCase()}`
    : name.replace(NON_ALNUM, ENV_SLOT_FILLER).toUpperCase();
}

/**
 * 这一行能选哪些类型：已保存的行只能在同一命名空间内换；Bearer 只给 Authorization；
 * 客户端证书只在 `allowClientCert`（远程「密钥」页）时给新增行，已保存的证书行不能换类型。
 */
export function kindOptions(
  row: McpCredentialRow,
  transport: string,
  allowClientCert = false,
): readonly McpCredentialKindValue[] {
  if (row.key === CLIENT_CERT_KEY && isClientCertRow(row)) return [CREDENTIAL_KIND.CLIENT_CERT];
  if (!row.key) {
    const kinds = credentialKindsFor(transport);
    return allowClientCert && transport !== TRANSPORT_STDIO
      ? [...kinds, CREDENTIAL_KIND.CLIENT_CERT]
      : kinds;
  }
  if (!row.key.startsWith(HEADER_SECRET_KEY_PREFIX)) {
    return [CREDENTIAL_KIND.ENV_SECRET, CREDENTIAL_KIND.API_KEY];
  }
  return row.key === AUTHORIZATION_SECRET_KEY
    ? [CREDENTIAL_KIND.BEARER, CREDENTIAL_KIND.HEADER, CREDENTIAL_KIND.API_KEY]
    : [CREDENTIAL_KIND.HEADER, CREDENTIAL_KIND.API_KEY];
}

/** 换类型：新增行切到 Bearer 时名称固定为 Authorization；切入 / 切出客户端证书时清空名称、值和路径。 */
export function withKind(row: McpCredentialRow, kind: McpCredentialKindValue): McpCredentialRow {
  if (kind === CREDENTIAL_KIND.BEARER && !row.key) {
    return { ...row, kind, name: AUTHORIZATION_HEADER, certPath: "", keyPath: "" };
  }
  const crossesCert = (kind === CREDENTIAL_KIND.CLIENT_CERT) !== isClientCertRow(row);
  if (crossesCert && !row.key) {
    return { ...row, kind, name: "", value: "", certPath: "", keyPath: "" };
  }
  return { ...row, kind };
}

/** Bearer 的值：只填令牌时补前缀，已带前缀不重复。 */
export function assembleValue(kind: McpCredentialKindValue, value: string): string {
  if (kind !== CREDENTIAL_KIND.BEARER) return value;
  const token = value.trim();
  return token.toLowerCase().startsWith(BEARER_SCHEME_PREFIX.toLowerCase())
    ? token
    : `${BEARER_SCHEME_PREFIX}${token}`;
}

/** 名称和值都填了的新增行（添加表单只认这些）。 */
export function filledRows(rows: readonly McpCredentialRow[]): McpCredentialRow[] {
  return rows.filter((row) => row.name.trim() && row.value.trim());
}

/** 问题行：重名（同一对外键）或只填了值没填名称。返回 i18n 键，没有问题时为 `null`。 */
export function credentialRowsProblem(
  rows: readonly McpCredentialRow[],
  transport: string,
): string | null {
  const seen = new Set<string>();
  for (const row of rows) {
    if (isClientCertRow(row) && !row.key && !row.certPath) {
      return "mcp.credential.problem.certMissing";
    }
    if (!row.name.trim()) {
      if (row.value.trim()) return "mcp.credential.problem.nameMissing";
      continue;
    }
    const key = rowKey(row, transport);
    if (seen.has(key)) return "mcp.credential.problem.duplicate";
    seen.add(key);
  }
  return null;
}

/** 客户端证书行的输入：没有值，只传路径（空表示保留已保存的引用）。 */
function clientCertInput(row: McpCredentialRow): McpCredentialInput {
  return {
    key: row.key,
    name: "",
    kind: row.kind,
    value: null,
    certPath: row.certPath || null,
    keyPath: row.certPath && row.keyPath ? row.keyPath : null,
  };
}

/**
 * 「密钥」页保存：已保存的行全部提交（可能只改了类型），新增行要求名称和值都填了；
 * 客户端证书行要求已保存或选了证书文件。
 */
export function rowsToInputs(rows: readonly McpCredentialRow[]): McpCredentialInput[] {
  const wanted = (row: McpCredentialRow) =>
    Boolean(row.key) ||
    (isClientCertRow(row) ? Boolean(row.certPath) : Boolean(row.name.trim() && row.value.trim()));
  return rows.filter(wanted).map((row) =>
    isClientCertRow(row)
      ? clientCertInput(row)
      : {
          key: row.key,
          name: row.name.trim(),
          kind: row.kind,
          value: row.value.trim() ? row.value : null,
        },
  );
}
