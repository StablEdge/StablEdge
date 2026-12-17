/**
 * 内嵌浏览器多身份（Cookie 隔离）前端状态。
 *
 * 身份列表真相源在宿主 `tap.db`（见 `commands::browser_identity`），本 store
 * 只做一次性拉取 + 乐观本地更新（CRUD 成功后用宿主返回值 / 本地推导直接patch
 * 内存，不整表重拉，减少列表编辑时的闪烁）。默认身份（`DEFAULT_BROWSER_IDENTITY_ID`）
 * 由宿主隐式提供，不落库、不可改名/删除——`browser_identity_list` 已经把它拼进
 * 返回数组首位，前端不需要另行合成。
 */
import { create } from "zustand";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { logger } from "../platform/log";
import type {
  BrowserIdentity,
  BrowserLegacyProfileChoice,
  BrowserLegacyProfileState,
} from "../generated/commands";
import { DEFAULT_BROWSER_IDENTITY_COLOR } from "../components/editor/browserIdentityConstants";

interface BrowserIdentityState {
  identities: BrowserIdentity[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  legacyProfile: BrowserLegacyProfileState | null;
  load: (defaultName: string) => Promise<void>;
  loadLegacyProfile: () => Promise<void>;
  chooseLegacyProfile: (choice: BrowserLegacyProfileChoice) => Promise<void>;
  create: (name: string, colorTag?: string) => Promise<BrowserIdentity | null>;
  rename: (id: string, name: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
}

function randomIdentityId(): string {
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const useBrowserIdentityStore = create<BrowserIdentityState>()((set, get) => ({
  identities: [],
  loaded: false,
  loading: false,
  error: null,
  legacyProfile: null,

  load: async (defaultName) => {
    if (get().loaded || get().loading) return;
    set({ loading: true, error: null });
    try {
      const identities = await invokeCmd(CMD.BROWSER_IDENTITY_LIST, { defaultName });
      set({ identities, loaded: true, loading: false });
    } catch (e) {
      logger.error(`加载浏览器身份列表失败: ${String(e)}`);
      set({ loading: false, error: String(e) });
    }
  },

  loadLegacyProfile: async () => {
    try {
      const legacyProfile = await invokeCmd(CMD.BROWSER_LEGACY_PROFILE_STATUS);
      set({ legacyProfile });
    } catch (e) {
      set({ error: String(e) });
    }
  },

  chooseLegacyProfile: async (choice) => {
    try {
      const legacyProfile = await invokeCmd(CMD.BROWSER_LEGACY_PROFILE_CHOOSE, { choice });
      set({ legacyProfile });
    } catch (e) {
      set({ error: String(e) });
      throw e;
    }
  },

  create: async (name, colorTag = DEFAULT_BROWSER_IDENTITY_COLOR) => {
    try {
      const created = await invokeCmd(CMD.BROWSER_IDENTITY_CREATE, {
        id: randomIdentityId(),
        name,
        colorTag,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({ identities: [...s.identities, created] }));
      return created;
    } catch (e) {
      logger.error(`创建浏览器身份失败: ${String(e)}`);
      set({ error: String(e) });
      return null;
    }
  },

  rename: async (id, name) => {
    try {
      await invokeCmd(CMD.BROWSER_IDENTITY_RENAME, {
        id,
        name,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({
        identities: s.identities.map((i) => (i.id === id ? { ...i, name } : i)),
      }));
      return true;
    } catch (e) {
      logger.error(`重命名浏览器身份失败: ${String(e)}`);
      set({ error: String(e) });
      return false;
    }
  },

  remove: async (id) => {
    try {
      await invokeCmd(CMD.BROWSER_IDENTITY_DELETE, {
        id,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({ identities: s.identities.filter((i) => i.id !== id) }));
      return true;
    } catch (e) {
      logger.error(`删除浏览器身份失败: ${String(e)}`);
      set({ error: String(e) });
      return false;
    }
  },
}));
