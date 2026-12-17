/**
 * MCP 凭据（两栏输入、类型 / 来源，设计 §11.1.1）前端常量。取值与宿主
 * `src-tauri/src/mcp/types_credentials.rs` / `constants_credentials.rs` 一致；改动时两端同步。
 */
import { TRANSPORT_STDIO } from "./constants";

export const CREDENTIAL_KIND = {
  BEARER: "bearer",
  HEADER: "header",
  API_KEY: "api_key",
  ENV_SECRET: "env_secret",
  /** 远程 mTLS 客户端证书（PEM 文件路径，只在「密钥」页选择，不进钥匙串）。 */
  CLIENT_CERT: "client_cert",
} as const;
export type McpCredentialKindValue = (typeof CREDENTIAL_KIND)[keyof typeof CREDENTIAL_KIND];

export const CREDENTIAL_SOURCE = {
  MANUAL: "manual",
  IMPORTED: "imported",
  /** 文件路径（客户端证书）。 */
  FILE: "file",
  /** 升级前保存、没有元数据的旧条目。 */
  UNKNOWN: "unknown",
} as const;
export type McpCredentialSourceValue = (typeof CREDENTIAL_SOURCE)[keyof typeof CREDENTIAL_SOURCE];

/** 远程服务器可选的类型（请求头类）。 */
export const REMOTE_CREDENTIAL_KINDS: readonly McpCredentialKindValue[] = [
  CREDENTIAL_KIND.BEARER,
  CREDENTIAL_KIND.HEADER,
  CREDENTIAL_KIND.API_KEY,
];
/** 本地服务器可选的类型（环境变量类）。 */
export const LOCAL_CREDENTIAL_KINDS: readonly McpCredentialKindValue[] = [
  CREDENTIAL_KIND.ENV_SECRET,
  CREDENTIAL_KIND.API_KEY,
];

export function credentialKindsFor(transport: string): readonly McpCredentialKindValue[] {
  return transport === TRANSPORT_STDIO ? LOCAL_CREDENTIAL_KINDS : REMOTE_CREDENTIAL_KINDS;
}

/** 客户端证书条目的固定对外键（宿主 `CLIENT_CERT_KEY`）。 */
export const CLIENT_CERT_KEY = "CLIENT_CERT";
/** 选择证书 / 私钥文件时的扩展名过滤（只支持未加密 PEM，扩展名只是方便筛选）。 */
export const CLIENT_CERT_FILE_EXTENSIONS = ["pem", "crt", "cer", "key"];

/** 导入文本 `stabledge.credentials` 及其字段名（宿主 `SE_FIELD_CREDENTIALS` 等）。 */
export const SE_FIELD_CREDENTIALS = "credentials";

/** 类型 / 来源文案的 i18n 键（固定前缀 + 枚举值）。 */
export const CREDENTIAL_KIND_I18N_PREFIX = "mcp.credential.kind.";
export const CREDENTIAL_SOURCE_I18N_PREFIX = "mcp.credential.source.";
