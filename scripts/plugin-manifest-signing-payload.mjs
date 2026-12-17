/**
 * 插件清单签名载荷：字段顺序、v3 规范化与签名字节的拼装。
 *
 * 从 scripts/package-plugin.mjs 原样搬出（逻辑未改），以便测试直接验证「签名字节」：
 * Rust 侧对应 `src-tauri/src/plugin/manifest/crypto.rs::signing_payload`，两端必须逐字节一致。
 */

import { canonicalContributions } from "./plugin-manifest-contributions.mjs";

const legacyFieldOrder = [
  "schema_version",
  "plugin_id",
  "name",
  "version",
  "entrypoint",
  "protocol_version",
  "minimum_app_version",
  "capabilities",
  "network_domains",
  "resource_limits",
  "workspaces",
  "agent_integration",
  // `ui.theme`：宿主主题样式表开关。位置与 Rust `PluginManifest` 字段顺序一致（v2 签名字节按序列化顺序）。
  "ui",
  "platforms",
  "files",
  "publisher",
  "signature",
];
const v3FieldOrder = [
  "schema_version",
  "plugin_id",
  "name",
  // v3 可选展示扩展；进签名字节，缺省时整字段不出现。
  "display_name",
  "description",
  "plugin_type",
  "icon",
  "i18n",
  "version",
  "minimum_app_version",
  "contributions",
  "workers",
  "triggers",
  "event_channels",
  "credentials",
  "requested_permissions",
  "required_services",
  // 宿主托管 AI 运行时的声明。必须进签名字节：它说的是"去哪取代码、拿什么参数在
  // 沙箱外把它跑起来"，不签名等于把这些交给任何能改到清单文件的人。
  "ai_runtime",
  "ui",
  "platforms",
  "files",
  "publisher",
  "publisher_key_id",
  "signature",
];

/** 清单写盘与签名共用的字段顺序。 */
export function manifestFieldOrder(manifest) {
  return manifest.schema_version === 3 ? v3FieldOrder : legacyFieldOrder;
}

function v3Value(field, value) {
  if (field === "contributions") return canonicalContributions(value);
  if (field === "workers") {
    return value.map((item) => {
      const worker = {
        id: item.id,
        entrypoint: item.entrypoint,
        protocol_version: item.protocol_version,
        isolation: item.isolation,
        activation: item.activation,
        resource_limits: {
          memory_mb: item.resource_limits.memory_mb,
          cpu_percent: item.resource_limits.cpu_percent,
          max_inflight: item.resource_limits.max_inflight,
        },
        execution_policy: item.execution_policy ?? "sandbox",
      };
      // 与 Rust `skip_serializing_if = "Vec::is_empty"` 一致：空数组/缺省不进签名字节。
      if (item.host_only_methods?.length) worker.host_only_methods = [...item.host_only_methods];
      return worker;
    });
  }
  if (field === "triggers") {
    return value.map((item) => ({ ...item, default_enabled: item.default_enabled ?? false }));
  }
  if (field === "event_channels") {
    return value.map((item) => {
      const channel = { ...item, default_enabled: item.default_enabled ?? false };
      if (!channel.credential_refs?.length) delete channel.credential_refs;
      if (!channel.protocols?.length) delete channel.protocols;
      return channel;
    });
  }
  if (field === "credentials") {
    return value.map((item) => {
      const credential = {
        ...item,
        kind: item.kind ?? "static",
        injection: { ...item.injection },
      };
      if (!credential.injection.prefix) delete credential.injection.prefix;
      if (credential.oauth2) {
        const oauth = {
          ...credential.oauth2,
          client_auth: credential.oauth2.client_auth ?? "none",
          token_request_encoding: credential.oauth2.token_request_encoding ?? "form",
          token_method: credential.oauth2.token_method ?? "post",
          response: {
            access_token: "/access_token",
            refresh_token: "/refresh_token",
            expires_in: "/expires_in",
            token_type: "/token_type",
            error: "/error",
            error_description: "/error_description",
            ...(credential.oauth2.response ?? {}),
          },
        };
        if (!oauth.scopes?.length) delete oauth.scopes;
        if (!oauth.response.metadata || Object.keys(oauth.response.metadata).length === 0) {
          delete oauth.response.metadata;
        }
        if (!oauth.authorization_params || Object.keys(oauth.authorization_params).length === 0) {
          delete oauth.authorization_params;
        }
        if (!oauth.token_params || Object.keys(oauth.token_params).length === 0) {
          delete oauth.token_params;
        }
        credential.oauth2 = oauth;
      }
      return credential;
    });
  }
  if (field === "requested_permissions" || field === "required_services") {
    return value.map((item) => ({ ...item, optional: item.optional ?? false }));
  }
  return value;
}

function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
    .join(",")}}`;
}

/** 签名覆盖的确切字节。调用前 `files`、`publisher_key_id` 必须已是最终值。 */
export function manifestSigningPayload(manifest) {
  const fieldOrder = manifestFieldOrder(manifest);
  const canonical = {};
  for (const field of fieldOrder) {
    if (field === "signature") canonical.signature = "";
    else if (
      field in manifest &&
      !(
        manifest.schema_version === 3 &&
        ["workers", "requested_permissions", "required_services"].includes(field) &&
        manifest[field].length === 0
      )
    ) {
      canonical[field] =
        manifest.schema_version === 3 ? v3Value(field, manifest[field]) : manifest[field];
    }
  }
  return manifest.schema_version === 3
    ? Buffer.concat([
        Buffer.from("STABLEDGE_PLUGIN_MANIFEST_V3\0", "utf8"),
        Buffer.from(canonicalize(canonical), "utf8"),
      ])
    : Buffer.from(JSON.stringify(canonical), "utf8");
}
