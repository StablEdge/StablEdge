import { useChannelDeliveryNotice } from "./useChannelDeliveryNotice";
import { useChannelThreadSync } from "./useChannelThreadSync";
import { useRemoteControlStatusSync } from "./useRemoteControlStatusSync";

/**
 * 远端控制要在主窗口上订阅的宿主事件，收拢成一个挂载点。
 *
 * 渲染根只挂这一个：以后再加渠道侧的事件（其它投递提示、账号状态），不必再去动布局组件。
 */
export function useRemoteControlHostEvents(
  refreshThreadList: (threadId: string) => void | Promise<void>,
  showChatPage: () => void,
): void {
  useChannelThreadSync(refreshThreadList);
  useChannelDeliveryNotice(showChatPage);
  // 侧栏角标要在不进页面时也亮：账号状态的常驻取数挂在这里。
  useRemoteControlStatusSync();
}
