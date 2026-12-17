/**
 * SSH 连接配置（profile）前端状态。
 *
 * 真相源在宿主 `user.db` 的 `ssh_profile` 表（按用户隔离）；密码 / 私钥
 * passphrase **只**进 OS keyring，`SshProfileInfo` 永不携带凭据——前端仅
 * 通过 `has_secret` 知道"已配置"。保存时 `secret` 为 write-only：null
 * 表示保留既有凭据不动。
 */
import { create } from "zustand";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { requireAccountScopeToken } from "../platform/accountScope";
import { logger } from "../platform/log";
import type {
  SshProfileInfo,
  SshProfileSaveRequest,
  SshTestConnectionResult,
} from "../generated/commands";

/** 认证方式 wire 值（与宿主 `remote/profile.rs` 的 `AUTH_METHOD_*` 对齐）。 */
export const SSH_AUTH_METHOD = {
  PASSWORD: "password",
  KEY: "key",
} as const;

interface SshProfileState {
  profiles: SshProfileInfo[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  save: (request: SshProfileSaveRequest) => Promise<SshProfileInfo | null>;
  remove: (id: string) => Promise<boolean>;
  /** 单次建连测试；指纹确认（unknown_host / host_key_mismatch）以 status 返回。 */
  test: (profileId: string) => Promise<SshTestConnectionResult>;
  /** 测试尚未保存的表单参数，不落库也不写 keyring。 */
  testDraft: (request: SshProfileSaveRequest) => Promise<SshTestConnectionResult>;
  /** 用户确认指纹后写入 TOFU 信任记录。 */
  trustHost: (host: string, port: number, fingerprint: string, keyType: string) => Promise<boolean>;
}

export const useSshProfileStore = create<SshProfileState>()((set, get) => ({
  profiles: [],
  loaded: false,
  loading: false,
  error: null,

  load: async () => {
    if (get().loaded || get().loading) return;
    set({ loading: true, error: null });
    try {
      const profiles = await invokeCmd(CMD.SSH_PROFILE_LIST);
      set({ profiles, loaded: true, loading: false });
    } catch (e) {
      logger.error(`加载 SSH 连接配置失败: ${String(e)}`);
      set({ loading: false, error: String(e) });
    }
  },

  save: async (request) => {
    try {
      const saved = await invokeCmd(CMD.SSH_PROFILE_SAVE, {
        request,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => {
        const rest = s.profiles.filter((p) => p.id !== saved.id);
        const profiles = [...rest, saved].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
        );
        return { profiles };
      });
      return saved;
    } catch (e) {
      logger.error(`保存 SSH 连接配置失败: ${String(e)}`);
      set({ error: String(e) });
      return null;
    }
  },

  remove: async (id) => {
    try {
      await invokeCmd(CMD.SSH_PROFILE_DELETE, {
        id,
        scopeToken: requireAccountScopeToken(),
      });
      set((s) => ({ profiles: s.profiles.filter((p) => p.id !== id) }));
      return true;
    } catch (e) {
      logger.error(`删除 SSH 连接配置失败: ${String(e)}`);
      set({ error: String(e) });
      return false;
    }
  },

  test: async (profileId) => {
    // 不吞错：认证失败等 Err 分支由调用方 catch 后按 code 渲染。
    return invokeCmd(CMD.SSH_TEST_CONNECTION, { profileId });
  },

  testDraft: async (request) => {
    return invokeCmd(CMD.SSH_TEST_CONNECTION_DRAFT, { request });
  },

  trustHost: async (host, port, fingerprint, keyType) => {
    try {
      await invokeCmd(CMD.SSH_TRUST_HOST, { host, port, fingerprint, keyType });
      return true;
    } catch (e) {
      logger.error(`写入主机指纹信任失败: ${String(e)}`);
      set({ error: String(e) });
      return false;
    }
  },
}));
