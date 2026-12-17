// Me 终端版端到端自检的「配一个模型」一段（scripts/check-me-tui-e2e.mjs）：经宿主的 me.* 桥方法走
// 和终端 /models 添加服务商同一条路（tui/src/me_models/pick.rs、discovery.rs）：
// 写 Key → 拉模型列表（核心要先确认地址就确认）→ 建服务商 → 加模型。路径和字段同 tui/src/me_models/wire.rs。

import { config } from "./me-tui-e2e-bridge.mjs";
import { FAKE_MODEL } from "./me-tui-e2e-fake.mjs";

/** 自检建的服务商 id、Key 序号。 */
export const PROVIDER_ID = "se-e2e";
export const KEY_SLOT = "1";
/** 本应用写进凭据库的 Key 引用（同 tui/src/me_models/wire.rs 的 KEY_REF_PREFIX）。 */
export const KEY_REF = `keychain:${PROVIDER_ID}/${KEY_SLOT}`;
/** 列表接口一页取满（MH `_PAGE_SIZE_MAX`）。 */
export const PAGE = Object.freeze({ page_size: "500" });
export const ROUTES = Object.freeze({
  providers: "/v1/config/providers",
  models: "/v1/config/models",
  presets: "/v1/config/provider-presets",
  discovery: "/v1/config/model-discovery",
});
/** Chat Completions 兼容的接入方式（MH 的连接类型名）。 */
export const COMPLETIONS_TYPE = "general_completions";
const ORIGIN_NOT_TRUSTED = "ORIGIN_NOT_TRUSTED";

/** 预设里挑「自定义」分组里 Chat Completions 兼容的接入方式（取不到返回 null）。 */
export function pickCustomOpenAI(presets) {
  const items = Array.isArray(presets) ? presets : [];
  for (const preset of items.filter((p) => p?.group === "custom")) {
    const conn = (preset?.connections ?? []).find((c) => c?.type === COMPLETIONS_TYPE);
    if (conn) return { preset, connection: conn };
  }
  return null;
}

/** 终端模型目录（models.list 的 items）里找刚加的那个模型的 key；只有一项时就是它。 */
export function catalogKeyOf(items, model = FAKE_MODEL) {
  const list = Array.isArray(items) ? items : [];
  const hit = list.find((it) => `${it?.key ?? ""} ${it?.display_name ?? ""}`.includes(model));
  return hit?.key ?? (list.length === 1 ? list[0]?.key : undefined) ?? null;
}

/** 拉模型列表要先确认地址时，核心给的地址（同 discovery.rs `untrusted_origin`）。 */
export function untrustedOrigin(found) {
  return found?.error?.code === ORIGIN_NOT_TRUSTED ? found.error.detail?.origin || null : null;
}

/** 配模型。`fake` 是假服务（baseUrl），`step(text)` 记一步。 */
export async function configure(client, fake, secret, step) {
  const presets = (await config(client, "GET", ROUTES.presets))?.items;
  const pick = pickCustomOpenAI(presets);
  if (!pick) {
    const seen = (presets ?? []).map(
      (p) => `${p?.id}[${p?.group}]:${(p?.connections ?? []).map((c) => c?.type).join("/")}`,
    );
    throw new Error(`预设里没有自定义的 Chat Completions 接入方式：${seen.join("，")}`);
  }
  await client.call("me.key.set", { provider: PROVIDER_ID, slot: KEY_SLOT, secret });
  const discover = () =>
    config(client, "POST", ROUTES.discovery, {
      body: {
        preset_id: pick.preset.id,
        connection_id: pick.connection.id,
        base_url: fake.baseUrl,
        key_ref: KEY_REF,
      },
    });
  let found = await discover();
  const origin = untrustedOrigin(found);
  if (origin) {
    await client.call("me.origins.trust", { key_ref: KEY_REF, origins: [origin] });
    step(`确认 Key 可发往 ${origin}`);
    found = await discover();
  }
  const listed = (found?.models ?? []).map((m) => m?.id);
  if (!listed.includes(FAKE_MODEL)) {
    throw new Error(`拉模型列表没拿到 ${FAKE_MODEL}：${JSON.stringify(found).slice(0, 300)}`);
  }
  step(`拉到模型列表（${pick.preset.id} / ${pick.connection.id}）`);
  await config(client, "POST", ROUTES.providers, {
    body: {
      id: PROVIDER_ID,
      type: pick.connection.type,
      preset: pick.preset.id,
      connection: pick.connection.id,
      config: { base_url: fake.baseUrl },
      initial_key: { key_ref: KEY_REF },
    },
  });
  const providerPath = `${ROUTES.providers}/${PROVIDER_ID}`;
  const revision = (await config(client, "GET", providerPath))?.revision;
  const models = [{ provider_model_name: FAKE_MODEL }];
  try {
    await config(client, "POST", `${providerPath}/models:bulk`, {
      body: { expected_revision: revision, models },
    });
  } catch (error) {
    // 老核心没有 models:bulk 就逐个建（同 discovery.rs `bulk_create`）。
    if (error.status !== 404) throw error;
    const body = {
      model_id: FAKE_MODEL,
      provider_id: PROVIDER_ID,
      config: { provider_model_name: FAKE_MODEL },
    };
    await config(client, "POST", ROUTES.models, { body });
  }
  step("建好服务商并加上模型");
}
