/**
 * 兜底模型链升级迁移：宿主为准之后，前端持久化里的旧链不能再盖掉宿主的值。
 *
 * 背景：以前兜底链只存在图形版 `modelStore` 的前端持久化（`stabedge-models` 的 `fallbackModels`），
 * 每次 `loadAssignments` 都拿本地那份整表推给 sidecar。现在宿主把链存进用户库（KV
 * `agent_fallback_models`）：宿主还没存过时 `agent_fallback_models_get` 回 `null`，图形版第一次加载
 * 把本地那份迁过去一次，之后只采纳宿主的值（`src/features/chat/model-failover/fallbackChain.ts`）。
 *
 * 做法：
 *   1. 登录到主壳层：首次加载完成后宿主一定有值（全新数据目录迁过去的是空链），不再是 `null`；
 *   2. 模拟老版本留下（或另一个窗口写的）本地旧链：改写当前账号的持久化快照，塞一条宿主里没有的模型；
 *   3. 刷新页面重走加载：宿主的链不变，本地快照被宿主的值替换回来。
 *
 * 不做的：「宿主没存过、本地有非空链 → 迁到宿主」这一步要在首次加载前就有本地快照，e2e 的全新
 * 数据目录造不出来，由 vitest `modelStore.fallbackChain.test.ts` 覆盖。不改 sidecar、不发消息。
 *
 * 运行：`wdio run e2e/wdio.conf.mjs --spec e2e/specs/fallback-models-migration.spec.mjs`
 * （需要 P10_E2E_USERNAME / P10_E2E_PASSWORD，见 e2e/README.md）。
 */
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";

/** 宿主命令名与 `src/platform/commands.ts` 的 CMD 同值。 */
const CMD = {
  FALLBACK_MODELS_GET: "agent_fallback_models_get",
};
/** `PERSIST_KEY.MODELS_STORAGE`；作用域键形如 `scope:<tenant>:<principal>:stabedge-models`。 */
const MODELS_STORAGE = "stabedge-models";
const SCOPED_PREFIX = "scope:";
const UNAVAILABLE_PREFIX = "scope:unavailable:";
/** 宿主里一定没有的模型 key（只写进本地快照）。 */
const STALE_MODEL = "e2e-stale-fallback-model";
const STATE_TIMEOUT_MS = 30_000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** 在 WebView 里调宿主命令；失败时把错误带回 Node 侧抛出。 */
async function invoke(cmd, args) {
  const result = await browser.executeAsync(
    (command, payload, done) => {
      const internals = window.__TAURI_INTERNALS__;
      if (!internals?.invoke) {
        done({
          ok: false,
          error: "window.__TAURI_INTERNALS__.invoke 不存在（不是 Tauri WebView？）",
        });
        return;
      }
      internals
        .invoke(command, payload)
        .then((value) => done({ ok: true, value }))
        .catch((error) => done({ ok: false, error: JSON.stringify(error) }));
    },
    cmd,
    args ?? {},
  );
  if (!result.ok) throw new Error(`宿主命令 ${cmd} 失败：${result.error}`);
  return result.value;
}

const hostChain = () => invoke(CMD.FALLBACK_MODELS_GET);

/** 当前账号的持久化快照 `{key, snapshot}`；没有就是 null。 */
function readSnapshot() {
  return browser.execute(
    (name, prefix, unavailable) => {
      const key = Object.keys(localStorage).find(
        (k) => k.startsWith(prefix) && !k.startsWith(unavailable) && k.endsWith(`:${name}`),
      );
      if (!key) return null;
      return { key, snapshot: JSON.parse(localStorage.getItem(key) ?? "null") };
    },
    MODELS_STORAGE,
    SCOPED_PREFIX,
    UNAVAILABLE_PREFIX,
  );
}

describe("兜底模型链：宿主为准", () => {
  before(async () => {
    await ensureLoggedInAndAtMainShell(browser);
  });

  it("首次加载后宿主已有链，本地旧链不再盖掉宿主", async () => {
    let hosted = null;
    await browser.waitUntil(
      async () => {
        hosted = await hostChain();
        return Array.isArray(hosted);
      },
      {
        timeout: STATE_TIMEOUT_MS,
        interval: 500,
        timeoutMsg: `${STATE_TIMEOUT_MS}ms 内宿主的兜底链仍是 null：首次加载没有把本地那份迁过去`,
      },
    );
    assert(!hosted.includes(STALE_MODEL), `宿主链里意外已有 ${STALE_MODEL}`);

    const persisted = await readSnapshot();
    assert(persisted?.snapshot?.state, `找不到当前账号的 ${MODELS_STORAGE} 持久化快照`);
    const stale = {
      ...persisted.snapshot,
      state: { ...persisted.snapshot.state, fallbackModels: [STALE_MODEL] },
    };
    await browser.execute(
      (key, value) => localStorage.setItem(key, value),
      persisted.key,
      JSON.stringify(stale),
    );

    await browser.refresh();
    await ensureLoggedInAndAtMainShell(browser);

    await browser.waitUntil(
      async () => {
        const after = await readSnapshot();
        const local = after?.snapshot?.state?.fallbackModels;
        return Array.isArray(local) && !local.includes(STALE_MODEL);
      },
      {
        timeout: STATE_TIMEOUT_MS,
        interval: 500,
        timeoutMsg: `${STATE_TIMEOUT_MS}ms 内本地快照仍是旧链：加载没有采纳宿主的值`,
      },
    );
    const after = await hostChain();
    assert(
      JSON.stringify(after) === JSON.stringify(hosted),
      `宿主的链被本地旧链改写了：之前 ${JSON.stringify(hosted)}，之后 ${JSON.stringify(after)}`,
    );
  });
});
