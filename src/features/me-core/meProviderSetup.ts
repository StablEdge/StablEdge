/**
 * 「添加供应商」与「更换 Key」的写入顺序（界面不碰 Key 明文以外的任何机密）：
 *
 * 1. `POST /v1/config/providers`（带 `initial_key.key_ref`）：先有供应商，宿主 D10 才查得到它的生效地址；
 * 2. `me_core_key_set`：明文只进钥匙串（发上游时宿主出口现取），宿主顺手按 status 的 `effective_origin` 登记地址；
 * 3. `POST /v1/config/models`：第一个模型；
 * 4. `POST /v1/config/providers/{id}/test`：语音类型核心一律回 TEST_NOT_SUPPORTED，不测。
 *
 * 哪一步失败就停在哪一步，抛 {@link MeSetupError}；前面已写入的保留，供应商建好之后的失败由列表里那一行
 * 接着处理（更换 Key、测试），不回滚。
 */
import { logger } from "../../platform/log";
import {
  createKey,
  createModel,
  createProvider,
  deleteModel,
  deleteProvider,
  listKeys,
  listProviderModels,
  meKeyDelete,
  meKeySet,
  MeConfigError,
  testProvider,
  trustOrigins,
} from "./meCoreApi";
import {
  ME_MODALITY,
  ME_RESOURCE_STATUS,
  type MeFieldIssue,
  type MeKey,
  type MeProviderType,
  type MeTestResult,
} from "./meCoreTypes";

/** 与宿主 `me_core/secrets.rs::key_ref` 同一格式：`keychain:<供应商 id>/<序号>`。 */
export const ME_KEY_REF_PREFIX = "keychain:";
export const ME_KEY_REF_SEPARATOR = "/";
export const ME_FIRST_KEY_SLOT = "1";

export type MeSetupStep = "provider" | "key" | "model" | "test";

export class MeSetupError extends Error {
  readonly step: MeSetupStep;
  readonly fieldIssues: MeFieldIssue[];

  constructor(step: MeSetupStep, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "MeSetupError";
    this.step = step;
    this.fieldIssues = cause instanceof MeConfigError ? cause.fieldIssues : [];
  }
}

export function meKeyRef(providerId: string, slot: string): string {
  return `${ME_KEY_REF_PREFIX}${providerId}${ME_KEY_REF_SEPARATOR}${slot}`;
}

/** `keychain:<provider>/<slot>` → `[provider, slot]`；别的写法（用户手写的 env: 等）为 null。 */
export function parseMeKeyRef(keyRef: string): [string, string] | null {
  if (!keyRef.startsWith(ME_KEY_REF_PREFIX)) return null;
  const rest = keyRef.slice(ME_KEY_REF_PREFIX.length);
  const at = rest.indexOf(ME_KEY_REF_SEPARATOR);
  return at > 0 && at < rest.length - 1 ? [rest.slice(0, at), rest.slice(at + 1)] : null;
}

export interface MeProviderSetupInput {
  type: MeProviderType;
  id: string;
  name: string;
  config: Record<string, unknown>;
  secret: string;
  modelId: string;
  upstreamField: string | null;
  upstreamModel: string;
}

async function step<T>(name: MeSetupStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new MeSetupError(name, error);
  }
}

/** 返回连接测试结果；没测（语音类型）时为 null。 */
export async function setupMeProvider(input: MeProviderSetupInput): Promise<MeTestResult | null> {
  const secret = input.secret.trim();
  const keyRef = secret ? meKeyRef(input.id, ME_FIRST_KEY_SLOT) : null;
  await step("provider", () =>
    createProvider({
      id: input.id,
      type: input.type.type,
      // 没填名字存类型 id，显示时按界面语言换成类型名（meProviderName），不存死某种语言的 label。
      name: input.name.trim() || input.type.type,
      config: input.config,
      ...(keyRef ? { initial_key: { key_ref: keyRef } } : {}),
    }),
  );
  if (secret) await step("key", () => meKeySet(input.id, ME_FIRST_KEY_SLOT, secret));
  const modality = input.type.modalities[0] ?? ME_MODALITY.LLM;
  if (input.upstreamField && input.upstreamModel.trim()) {
    await step("model", () =>
      createModel({
        model_id: input.modelId.trim(),
        provider_id: input.id,
        modality,
        config: { [input.upstreamField as string]: input.upstreamModel.trim() },
      }),
    );
  }
  if (modality !== ME_MODALITY.LLM) return null;
  return step("test", () => testProvider(input.id));
}

/**
 * 更换或补一把 Key：已有本应用写的 Key 就原位换明文（key_ref 不变，配置不用改）；
 * 没有就用第 1 个序号写钥匙串，再把引用加进配置。返回写入的 key_ref（供单测这把 Key）。
 */
export async function saveMeProviderKey(
  providerId: string,
  keys: MeKey[],
  secret: string,
): Promise<string> {
  const own = keys
    .map((key) => parseMeKeyRef(key.key_ref))
    .find((parts) => parts?.[0] === providerId);
  if (own) {
    await meKeySet(own[0], own[1], secret.trim());
    return meKeyRef(own[0], own[1]);
  }
  const keyRef = meKeyRef(providerId, ME_FIRST_KEY_SLOT);
  await meKeySet(providerId, ME_FIRST_KEY_SLOT, secret.trim());
  await createKey(providerId, keyRef);
  return keyRef;
}

/**
 * 「地址未确认」但核心没给出被拦的 Key 时的确认入口：把核心自己算出的 `effective_origin` 登记给
 * 这个供应商里还没放行的 Key（都没标就给全部启用的 Key）。地址取自核心，界面不推断（同 D10）。
 * 接口幂等，失败时用户再点一次即可（原样重发）。返回登记了几把 Key。
 */
export async function trustProviderOrigin(providerId: string, origin: string): Promise<number> {
  const keys = await listKeys(providerId);
  const pending = keys.filter((key) => key.status === ME_RESOURCE_STATUS.PENDING_TRUST);
  const targets = pending.length ? pending : keys.filter((key) => key.enabled);
  for (const key of targets) await trustOrigins(key.key_ref, [origin]);
  return targets.length;
}

/**
 * 删除供应商：先删它下面的模型（核心对还有模型的供应商回 409，P-006），再删供应商，最后把本应用替它
 * 写进钥匙串的明文一并删掉（配置里删了引用，明文不该留在系统里）。
 * 中途失败就停并抛出：已删的模型不恢复，列表重读后用户再点一次即可接着删。
 * 钥匙串删除失败只记日志：配置已经删了，下次同名供应商写 Key 时会覆盖。
 */
export async function removeMeProvider(providerId: string): Promise<void> {
  for (const model of await listProviderModels(providerId)) {
    await deleteModel(model.model_id);
  }
  const own = (await listKeys(providerId))
    .map((key) => parseMeKeyRef(key.key_ref))
    .filter((parts): parts is [string, string] => parts?.[0] === providerId);
  await deleteProvider(providerId);
  for (const [provider, slot] of own) {
    await meKeyDelete(provider, slot).catch((error: unknown) =>
      logger.warn("[me-core] keychain cleanup failed", { provider, slot, error }),
    );
  }
}
