/**
 * 启用版本管理（§4.6「项目不是仓库」）：只在用户点状态栏的「启用版本管理」、或新建项目时勾选
 * 「初始化 Git 仓库」时才 `git init`，打开项目不再自动建库。
 *
 * 首次提交用用户已有的全局身份；宿主报 `GIT_OPS_IDENTITY_MISSING` 时弹出身份引导，用户填写姓名、
 * 邮箱并选择写入全局还是只写当前仓库后重发。宿主在 init 之前就检查身份，不会留下半初始化的 `.git`。
 */
import { create } from "zustand";
import type { GitIdentityInput } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { invokeCmd } from "../../platform/invoke";
import { useGitStore } from "../../stores/gitStore";
import { useGitActionsStore } from "./gitActionsStore";
import { errorNotice, isCode, notice, rootKey } from "./gitActionsNotice";

interface RepoInitState {
  /** 正在初始化的仓库根（比较键）。 */
  busyKey: string | null;
  /** 没有提交身份时等待用户填写；`invalid` 表示上次填写被宿主拒绝。 */
  identityPrompt: { root: string; invalid: boolean } | null;
  /**
   * 新建项目时勾了「初始化 Git 仓库」、但还没打开的项目（比较键）。宿主只允许在当前
   * 窗口的项目里 init，所以等状态栏看到它成为当前项目时再执行。只在内存里，应用重启后
   * 用户仍可点「启用版本管理」。
   */
  pendingKeys: Record<string, true>;
  /** 初始化 `root`；返回是否新建了仓库。 */
  enable: (root: string, identity?: GitIdentityInput) => Promise<boolean>;
  dismissIdentity: () => void;
  requestOnOpen: (root: string) => void;
  /** 取出并清除 `root` 的待初始化标记。 */
  takePending: (root: string) => boolean;
}

export const useRepoInitStore = create<RepoInitState>((set, get) => ({
  busyKey: null,
  identityPrompt: null,
  pendingKeys: {},

  enable: async (root, identity) => {
    const key = rootKey(root);
    if (get().busyKey) return false;
    set({ busyKey: key });
    try {
      const result = await invokeCmd(CMD.GIT_ENSURE_REPO, { root, identity: identity ?? null });
      set({ identityPrompt: null });
      useGitActionsStore.setState({
        notice: result.initialized
          ? notice("success", "gitActions.notice.repoEnabled")
          : notice("info", "gitActions.notice.repoNotInitialized"),
      });
      await useGitStore.getState().refresh(root);
      return result.initialized;
    } catch (error) {
      if (isCode(error, ERROR_CODE.GIT_OPS_IDENTITY_MISSING)) {
        set({ identityPrompt: { root, invalid: !!identity } });
      } else {
        set({ identityPrompt: null });
        useGitActionsStore.setState({ notice: errorNotice(error) });
      }
      return false;
    } finally {
      set({ busyKey: null });
    }
  },

  dismissIdentity: () => set({ identityPrompt: null }),

  requestOnOpen: (root) =>
    set((s) => ({ pendingKeys: { ...s.pendingKeys, [rootKey(root)]: true } })),

  takePending: (root) => {
    const key = rootKey(root);
    if (!get().pendingKeys[key]) return false;
    set((s) => {
      const { [key]: _taken, ...rest } = s.pendingKeys;
      return { pendingKeys: rest };
    });
    return true;
  },
}));
