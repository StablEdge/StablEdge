/**
 * 插件窗口的打开入口注册点（`plugin-window/usePluginWindowBridge` 启动时注册）。
 *
 * 原先供信息条 `opens.kind = window` 菜单项使用；用户 11-14 定信息条不再提供开窗入口
 * 后，目前没有读取方。保留它是因为 plugin-window 仍在注册，且这是 plugin-pages 不直接
 * 依赖窗口 platform 封装的唯一接缝，日后宿主侧入口要开窗时可直接复用，不必再改目录结构。
 */
export interface PluginWindowOpenRequest {
  pluginId: string;
  /** manifest `contributions.windows[].id`；已在目录阶段核对属于同一插件。 */
  windowId: string;
  /** 由宿主菜单点击触发，始终为 `true`；宿主仍按用户激活规则复核。 */
  userActivated: boolean;
}

export type PluginWindowOpener = (request: PluginWindowOpenRequest) => Promise<void>;

let opener: PluginWindowOpener | null = null;

/** 注册窗口打开实现，返回注销函数（只在仍是自己时才注销）。 */
export function registerPluginWindowOpener(next: PluginWindowOpener): () => void {
  opener = next;
  return () => {
    if (opener === next) opener = null;
  };
}

export function currentPluginWindowOpener(): PluginWindowOpener | null {
  return opener;
}
