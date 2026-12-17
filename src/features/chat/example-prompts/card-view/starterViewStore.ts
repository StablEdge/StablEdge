/**
 * 示例卡查看浮层的单例状态：同一时间最多一个浮层。
 *
 * - `active`：当前打开的是哪张卡（卡位 id、点开时的卡片快照、锚点与查看按钮）。开另一张会直接替换，
 *   旧浮层随之卸载并回收会话。
 * - 会话绑定：宿主签发的 instanceId → 开浮层时那张卡（pluginId、cardId、source）。页面调
 *   `starter_view.apply` 时只按 instanceId 找回这张卡，页面指定不了别的卡；每个浮层只认一次。
 */
import { create } from "zustand";
import type { PluginStarterCard, PluginStarterCardSource } from "../../../../generated/commands";

export interface StarterViewOpenRequest {
  /** 卡位 id（`plugin:<pluginId>:<cardId>`），卡片消失时据此关浮层。 */
  slotId: string;
  /** 点开时的卡片快照：只用来画标题行和开会话，apply 时另取最新的。 */
  card: PluginStarterCard;
  /** 浮层锚定的卡片外壳。 */
  anchor: HTMLElement;
  /** 查看按钮：关浮层后焦点回到这里。 */
  trigger: HTMLElement;
}

export interface StarterViewActive extends StarterViewOpenRequest {
  /** 每次打开加一，作浮层的 key：换卡或重开都是新的一个。 */
  seq: number;
}

export interface StarterViewCloseOptions {
  /** 焦点回到查看按钮（×、Esc、页面 `ui.close`）；点外面、点别的卡、切对话时不抢焦点。 */
  restoreFocus?: boolean;
}

interface StarterViewState {
  active: StarterViewActive | null;
}

export const useStarterViewStore = create<StarterViewState>(() => ({ active: null }));

let openSeq = 0;

export function openStarterView(request: StarterViewOpenRequest): void {
  openSeq += 1;
  useStarterViewStore.setState({ active: { ...request, seq: openSeq } });
}

export function closeStarterView(options: StarterViewCloseOptions = {}): void {
  const { active } = useStarterViewStore.getState();
  if (!active) return;
  useStarterViewStore.setState({ active: null });
  if (options.restoreFocus && active.trigger.isConnected) active.trigger.focus();
}

/** 只关第 `seq` 次打开的那个浮层：迟到的关闭不会误关之后新开的。 */
export function closeStarterViewIfCurrent(
  seq: number,
  options: StarterViewCloseOptions = {},
): void {
  if (useStarterViewStore.getState().active?.seq === seq) closeStarterView(options);
}

/** 查看按钮：同一张卡再点一下是关，别的卡是先关当前的再开。 */
export function toggleStarterView(request: StarterViewOpenRequest): void {
  const { active } = useStarterViewStore.getState();
  if (active?.slotId === request.slotId) {
    closeStarterView({ restoreFocus: true });
    return;
  }
  openStarterView(request);
}

export function isStarterViewOpenFor(slotId: string): boolean {
  return useStarterViewStore.getState().active?.slotId === slotId;
}

/** 会话绑定的那张卡。 */
export interface StarterViewBinding {
  pluginId: string;
  cardId: string;
  source: PluginStarterCardSource;
}

interface BindingEntry extends StarterViewBinding {
  applied: boolean;
}

const bindings = new Map<string, BindingEntry>();

export function bindStarterViewInstance(instanceId: string, binding: StarterViewBinding): void {
  bindings.set(instanceId, { ...binding, applied: false });
}

export function unbindStarterViewInstance(instanceId: string): void {
  bindings.delete(instanceId);
}

/**
 * 认领这个浮层唯一的一次 apply：第一次返回绑定的卡并记下已用，之后（或会话已回收）返回 null。
 */
export function claimStarterViewApply(instanceId: string): StarterViewBinding | null {
  const entry = bindings.get(instanceId);
  if (!entry || entry.applied) return null;
  entry.applied = true;
  return { pluginId: entry.pluginId, cardId: entry.cardId, source: entry.source };
}

/** 测试用：清空单例与绑定。 */
export function resetStarterViewStore(): void {
  bindings.clear();
  useStarterViewStore.setState({ active: null });
}
