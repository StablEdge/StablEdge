/**
 * 界面调本地模型核心：配置接口一律经宿主 `me_core_config_request` 代调（宿主查白名单后经 sidecar 管道
 * 交给 MH 组件），Key 明文只经 `me_core_key_set` 进钥匙串，Key 的来源信任表由宿主保管（`me_key_origins_*`）。
 * 路径参数各自 `encodeURIComponent` 成一个路径段（宿主白名单只认单段）。
 *
 * 写入约定（对齐稿 v0.2 §2.10）：revision 是整份 config.yaml 的，任何写入后都会变，所以每次写前先 GET 拿当前
 * revision；PATCH 放在请求体，DELETE 放在 `?revision=`。非 2xx 抛 {@link MeConfigError}。
 */
import { captureAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import type { CoreStatus, JsonValue } from "../../generated/commands";
import type {
  MeErrorBody,
  MeFieldIssue,
  MeKey,
  MeListBody,
  MeModel,
  MeProvider,
  MeProviderType,
  MeTestResult,
} from "./meCoreTypes";

export const ME_CONFIG_ROUTE = {
  PROVIDERS: "/v1/config/providers",
  MODELS: "/v1/config/models",
  PROVIDER_TYPES: "/v1/config/provider-types",
} as const;

const SCOPE_UNAVAILABLE = "ACCOUNT_SCOPE_UNAVAILABLE";
const QUERY_REVISION = "revision";
const QUERY_PROVIDER = "provider";
const QUERY_PAGE_SIZE = "page_size";
/** 核心列表接口单页上限（MH `_PAGE_SIZE_MAX`）。 */
const PAGE_SIZE_MAX = "500";

type Method = "GET" | "POST" | "PATCH" | "DELETE";

/** 核心配置接口回了非 2xx。`fieldIssues` 已去掉 `in_file` 的旧错误。 */
export class MeConfigError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldIssues: MeFieldIssue[];

  constructor(status: number, body: MeErrorBody | null) {
    super(body?.message || `HTTP ${status}`);
    this.name = "MeConfigError";
    this.status = status;
    this.code = body?.error_code ?? "";
    this.fieldIssues = (body?.details?.errors ?? []).filter((issue) => !issue.in_file);
  }
}

function scopeToken() {
  const token = captureAccountScopeToken();
  if (!token) throw new Error(SCOPE_UNAVAILABLE);
  return token;
}

const seg = (value: string) => encodeURIComponent(value);

export async function meConfigRequest<T>(
  method: Method,
  path: string,
  options: { query?: Record<string, string>; body?: unknown } = {},
): Promise<T> {
  const request = {
    method,
    path,
    query: options.query ?? null,
    body: (options.body ?? null) as JsonValue | null,
  };
  const response = await invokeCmd(CMD.ME_CORE_CONFIG_REQUEST, {
    request,
    scopeToken: scopeToken(),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new MeConfigError(response.status, response.body as MeErrorBody | null);
  }
  return response.body as T;
}

const items = <T>(body: MeListBody<T> | null): T[] => body?.items ?? [];

export const meCoreStatus = (): Promise<CoreStatus> => invokeCmd(CMD.ME_CORE_STATUS);

export const meCoreRestart = (): Promise<CoreStatus> =>
  invokeCmd(CMD.ME_CORE_RESTART, { scopeToken: scopeToken() });

/** 只写钥匙串，返回值恒为 `true`（发上游时宿主出口现取）。宿主顺手登记该供应商的地址（D10）。 */
export const meKeySet = (provider: string, slot: string, secret: string): Promise<boolean> =>
  invokeCmd(CMD.ME_CORE_KEY_SET, { provider, slot, secret, scopeToken: scopeToken() });

export const meKeyDelete = (provider: string, slot: string): Promise<void> =>
  invokeCmd(CMD.ME_CORE_KEY_DELETE, { provider, slot, scopeToken: scopeToken() });

export async function listProviderTypes(): Promise<MeProviderType[]> {
  return items(
    await meConfigRequest<MeListBody<MeProviderType>>("GET", ME_CONFIG_ROUTE.PROVIDER_TYPES),
  );
}

export async function listProviders(): Promise<MeProvider[]> {
  return items(await meConfigRequest<MeListBody<MeProvider>>("GET", ME_CONFIG_ROUTE.PROVIDERS));
}

export async function listKeys(providerId: string): Promise<MeKey[]> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(providerId)}/keys`;
  return items(await meConfigRequest<MeListBody<MeKey>>("GET", path));
}

export async function listModels(): Promise<MeModel[]> {
  const query = { [QUERY_PAGE_SIZE]: PAGE_SIZE_MAX };
  return items(
    await meConfigRequest<MeListBody<MeModel>>("GET", ME_CONFIG_ROUTE.MODELS, { query }),
  );
}

/** 一个供应商下的全部模型（删除供应商前连带删、行内列表都用）。 */
export async function listProviderModels(providerId: string): Promise<MeModel[]> {
  const query = { [QUERY_PROVIDER]: providerId, [QUERY_PAGE_SIZE]: PAGE_SIZE_MAX };
  return items(
    await meConfigRequest<MeListBody<MeModel>>("GET", ME_CONFIG_ROUTE.MODELS, { query }),
  );
}

export function createProvider(body: Record<string, unknown>, dryRun = false): Promise<MeProvider> {
  const query = dryRun ? { dry_run: "true" } : undefined;
  return meConfigRequest<MeProvider>("POST", ME_CONFIG_ROUTE.PROVIDERS, { body, query });
}

export function createKey(providerId: string, keyRef: string): Promise<MeKey> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(providerId)}/keys`;
  return meConfigRequest<MeKey>("POST", path, { body: { key_ref: keyRef } });
}

export function createModel(body: Record<string, unknown>): Promise<MeModel> {
  return meConfigRequest<MeModel>("POST", ME_CONFIG_ROUTE.MODELS, { body });
}

/** 先 GET 拿当前 revision，再 PATCH（revision 放请求体）。 */
export async function patchProvider(
  id: string,
  patch: Record<string, unknown>,
): Promise<MeProvider> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(id)}`;
  const current = await meConfigRequest<MeProvider>("GET", path);
  return meConfigRequest<MeProvider>("PATCH", path, {
    body: { ...patch, revision: current.revision },
  });
}

/** 先 GET 拿当前 revision，再 PATCH；`config` 按键合并，没给的键不动。 */
export async function patchModel(
  modelId: string,
  patch: Record<string, unknown>,
): Promise<MeModel> {
  const path = `${ME_CONFIG_ROUTE.MODELS}/${seg(modelId)}`;
  const current = await meConfigRequest<MeModel>("GET", path);
  return meConfigRequest<MeModel>("PATCH", path, {
    body: { ...patch, revision: current.revision },
  });
}

/** 先 GET 拿当前 revision，再 DELETE（revision 放查询串）。 */
export async function deleteProvider(id: string): Promise<void> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(id)}`;
  const current = await meConfigRequest<MeProvider>("GET", path);
  await meConfigRequest<unknown>("DELETE", path, { query: { [QUERY_REVISION]: current.revision } });
}

/** 先 GET 拿当前 revision，再 DELETE。revision 是整份配置的，所以连续删时每次都要现取。 */
export async function deleteModel(modelId: string): Promise<void> {
  const path = `${ME_CONFIG_ROUTE.MODELS}/${seg(modelId)}`;
  const current = await meConfigRequest<MeModel>("GET", path);
  await meConfigRequest<unknown>("DELETE", path, { query: { [QUERY_REVISION]: current.revision } });
}

/** 停用 / 启用一把 Key：先 GET 拿 revision 再 PATCH（同供应商）。 */
export async function patchKey(
  providerId: string,
  keyRef: string,
  patch: Record<string, unknown>,
): Promise<MeKey> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(providerId)}/keys/${seg(keyRef)}`;
  const current = await meConfigRequest<MeKey>("GET", path);
  return meConfigRequest<MeKey>("PATCH", path, { body: { ...patch, revision: current.revision } });
}

export async function deleteKey(providerId: string, keyRef: string): Promise<void> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(providerId)}/keys/${seg(keyRef)}`;
  const current = await meConfigRequest<MeKey>("GET", path);
  await meConfigRequest<unknown>("DELETE", path, { query: { [QUERY_REVISION]: current.revision } });
}

export function testProvider(id: string, keyRef?: string): Promise<MeTestResult> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(id)}/test`;
  return meConfigRequest<MeTestResult>("POST", path, { body: keyRef ? { key_ref: keyRef } : {} });
}

/** 只测一把 Key（不改供应商状态以外的配置）；不给 `modelId` 时核心自己挑一个模型。 */
export function testKey(
  providerId: string,
  keyRef: string,
  modelId?: string,
): Promise<MeTestResult> {
  const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${seg(providerId)}/keys/${seg(keyRef)}/test`;
  return meConfigRequest<MeTestResult>("POST", path, {
    body: modelId ? { model_id: modelId } : {},
  });
}

/** 「信任这个地址」：允许这把 Key 发往这些地址（每次 1～20 个，幂等），返回它现在的全部信任地址。 */
export const trustOrigins = (keyRef: string, origins: string[]): Promise<string[]> =>
  invokeCmd(CMD.ME_KEY_ORIGINS_TRUST, { keyRef, origins, scopeToken: scopeToken() });
