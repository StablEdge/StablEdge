/**
 * 密码保管箱前端状态。
 *
 * 真相源在宿主 `browser_credentials.db`（AES-256-GCM 加密落库，见
 * `commands::browser_credential`）。前端**永远拿不到明文/密文密码**——
 * `browser_credential_list` / `_find_for_domain` 只返回 `BrowserCredentialSummary`
 * （domain / username / owner / verified / updatedAt），密码只在调用 `browser_credential_autofill`
 * 时由宿主直接注入目标标签，不经过本 store 或任何 React 状态。
 *
 * 本 store 只管 `owner = user` 的用户条目；agent 自有账号（`owner = agent`）由设置页
 * `AgentBrowserAccountsList` 单独读取，两者互不可见。
 */
import { create } from "zustand";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { logger } from "../platform/log";
import type { BrowserCredentialSummary } from "../generated/commands";

interface BrowserCredentialState {
  credentials: BrowserCredentialSummary[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  upsert: (
    domain: string,
    username: string,
    password: string,
    id?: string,
  ) => Promise<BrowserCredentialSummary | null>;
  remove: (id: string) => Promise<boolean>;
  findForDomain: (domain: string) => Promise<BrowserCredentialSummary[]>;
  autofill: (tabId: string, credentialId: string) => Promise<boolean>;
}

export const useBrowserCredentialStore = create<BrowserCredentialState>()((set, get) => ({
  credentials: [],
  loaded: false,
  loading: false,
  error: null,

  load: async () => {
    if (get().loaded || get().loading) return;
    set({ loading: true, error: null });
    try {
      const credentials = await invokeCmd(CMD.BROWSER_CREDENTIAL_LIST, { owner: null });
      set({ credentials, loaded: true, loading: false });
    } catch (e) {
      logger.error(`加载密码保管箱失败: ${String(e)}`);
      set({ loading: false, error: String(e) });
    }
  },

  upsert: async (domain, username, password, id) => {
    try {
      const saved = await invokeCmd(CMD.BROWSER_CREDENTIAL_UPSERT, {
        id: id ?? null,
        domain,
        username,
        password,
        owner: null,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({
        credentials: [saved, ...s.credentials.filter((c) => c.id !== saved.id)],
      }));
      return saved;
    } catch (e) {
      logger.error(`保存密码保管箱记录失败: ${String(e)}`);
      set({ error: String(e) });
      return null;
    }
  },

  remove: async (id) => {
    try {
      await invokeCmd(CMD.BROWSER_CREDENTIAL_DELETE, {
        id,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({ credentials: s.credentials.filter((c) => c.id !== id) }));
      return true;
    } catch (e) {
      logger.error(`删除密码保管箱记录失败: ${String(e)}`);
      set({ error: String(e) });
      return false;
    }
  },

  findForDomain: async (domain) => {
    try {
      return await invokeCmd(CMD.BROWSER_CREDENTIAL_FIND_FOR_DOMAIN, { domain, owner: null });
    } catch (e) {
      logger.error(`按域名查询密码保管箱失败: ${String(e)}`);
      return [];
    }
  },

  autofill: async (tabId, credentialId) => {
    try {
      return await invokeCmd(CMD.BROWSER_CREDENTIAL_AUTOFILL, { tabId, credentialId });
    } catch (e) {
      logger.error(`自动填充登录表单失败: ${String(e)}`);
      return false;
    }
  },
}));
