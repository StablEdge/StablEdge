/*
 * 形象存档与问话会话，都只存在本机 storage.kv。
 * 存档：{ version, appearance: { shape, color, eyes, mouth }, locked_at, quiet }。
 * 读失败、没有、结构不对一律当作没存档（回到设计界面），不报错；部件 id 不认识时回落第一项。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const R = NS.roleData;
  const APPEARANCE_FIELDS = ["shape", "color", "eyes", "mouth"];

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function pickId(ids, value) {
    return ids.includes(value) ? value : ids[0];
  }

  function normalizeAppearance(raw) {
    const source = isPlainObject(raw) ? raw : {};
    return {
      shape: pickId(R.SHAPE_IDS, source.shape),
      color: pickId(R.COLOR_IDS, source.color),
      eyes: pickId(R.EYE_IDS, source.eyes),
      mouth: pickId(R.MOUTH_IDS, source.mouth),
    };
  }

  function defaultAppearance() {
    return { ...R.PRESETS[C.DEFAULT_PRESET] };
  }

  function randomAppearance(random = Math.random) {
    const pick = (items) => items[Math.floor(random() * items.length) % items.length];
    return {
      shape: pick(R.SHAPE_IDS),
      color: pick(R.COLOR_IDS),
      eyes: pick(R.EYE_IDS),
      mouth: pick(R.MOUTH_IDS),
    };
  }

  function sameAppearance(a, b) {
    return APPEARANCE_FIELDS.every((field) => a[field] === b[field]);
  }

  /** 结构对才认；字段值只要是字符串就收下，具体 id 交给 normalizeAppearance 回落。 */
  function parseProfile(raw) {
    if (!isPlainObject(raw) || raw.version !== C.PROFILE_VERSION) return null;
    const appearance = raw.appearance;
    if (!isPlainObject(appearance)) return null;
    if (!APPEARANCE_FIELDS.every((field) => typeof appearance[field] === "string")) return null;
    if (!Number.isFinite(raw.locked_at)) return null;
    return {
      version: C.PROFILE_VERSION,
      appearance: normalizeAppearance(appearance),
      locked_at: raw.locked_at,
      quiet: raw.quiet === true,
    };
  }

  function makeProfile(appearance, quiet, now = Date.now()) {
    return {
      version: C.PROFILE_VERSION,
      appearance: normalizeAppearance(appearance),
      locked_at: now,
      quiet: quiet === true,
    };
  }

  async function loadProfile(api) {
    try {
      return parseProfile(await api.storage.get(C.KV_PROFILE_KEY));
    } catch {
      return null;
    }
  }

  /** 失败时抛出，由调用方决定怎么提示；内存里的形象照常使用。 */
  function saveProfile(api, profile) {
    return api.storage.set(C.KV_PROFILE_KEY, profile);
  }

  async function loadThreadId(api) {
    try {
      const saved = await api.storage.get(C.KV_THREAD_KEY);
      return isPlainObject(saved) && typeof saved.thread_id === "string" && saved.thread_id ? saved.thread_id : null;
    } catch {
      return null;
    }
  }

  /** 会话 id 丢了只是下次另开一条对话，所以写失败不打扰用户。 */
  async function saveThreadId(api, threadId) {
    try {
      if (threadId) await api.storage.set(C.KV_THREAD_KEY, { thread_id: threadId });
      else await api.storage.delete(C.KV_THREAD_KEY);
    } catch {
      // 见函数注释。
    }
  }

  NS.storage = Object.freeze({
    normalizeAppearance,
    defaultAppearance,
    randomAppearance,
    sameAppearance,
    parseProfile,
    makeProfile,
    loadProfile,
    saveProfile,
    loadThreadId,
    saveThreadId,
  });
})();
