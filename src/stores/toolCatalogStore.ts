import { create } from "zustand";
import type { SidecarGet } from "../platform/sidecar";
import { sidecarFetch } from "../platform/sidecar";

/**
 * 无人值守工具白名单的可选项。wire shape 来自 sidecar OpenAPI 生成物，别在这里另抄一份
 * ——这份清单的全部意义就是"和 Python 那边实际 bind 的工具表对得上"。
 */
export type AllowlistToolOption = SidecarGet<"/api/v1/tools/unattended-allowlist">[number];

interface ToolCatalogState {
  options: AllowlistToolOption[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  /** 已加载过就直接返回；`force` 用于失败后重试。 */
  load: (force?: boolean) => Promise<void>;
}

/**
 * 工具清单是整机级的（跟着 sidecar 的工具表走，不属于某个节点或某个任务），所以放全局
 * store 缓存一份：画布上开合几个 agent 节点不该各自打一次请求。
 *
 * 不做 persist：清单随版本升级会变，缓存到磁盘只会让升级后第一次打开看到旧名字。
 */
export const useToolCatalogStore = create<ToolCatalogState>((set, get) => ({
  options: [],
  loaded: false,
  loading: false,
  error: null,

  load: async (force = false) => {
    if (get().loading) return;
    if (get().loaded && !force) return;
    set({ loading: true, error: null });
    try {
      const options = await sidecarFetch<SidecarGet<"/api/v1/tools/unattended-allowlist">>(
        "/api/v1/tools/unattended-allowlist",
      );
      set({ options, loaded: true });
    } catch (error) {
      // 这里刻意把 sidecar 未就绪也当错误上屏：白名单是"到点无人值守跑"的权限声明，
      // 静默给一个空清单会让人以为"这个任务不需要任何工具"。
      set({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      set({ loading: false });
    }
  },
}));
