import { create } from "zustand";

/**
 * 刚装上的能力（技能 / 插件）在「已装载」里高亮一小会儿。
 *
 * 安装完会跳回已装载页，但那里可能已经有几十张卡片，新的那张按名称排序落在哪儿完全
 * 无法预期——不给个标记，用户装完只能自己一张张找。这里只记"谁是新的"，怎么亮由卡片
 * 自己决定（`index.css` 的 `.sd-ability-new` 画光圈，`features/skills/abilityRing.ts` 管
 * 进出场）。注意本文件的计时器从"安装成功"起算，比卡片挂载早，所以它只负责摘掉高亮，
 * 淡出得由卡片那侧从"高亮变假"的那一刻开始收尾。
 */
export type AbilityKind = "skill" | "plugin";

/** 高亮存活时长：够扫一遍网格，又不会一直转着分散注意力。 */
export const ABILITY_HIGHLIGHT_MS = 12_000;

function highlightKey(kind: AbilityKind, id: string): string {
  return `${kind}:${id}`;
}

interface AbilityHighlightState {
  /** 形如 `skill:my-skill` / `plugin:com.acme.demo`。 */
  keys: readonly string[];
  mark: (kind: AbilityKind, id: string) => void;
  reset: () => void;
}

/** 在途的到期计时器；不参与渲染，所以不放 state。 */
const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelExpiry(key: string): void {
  const timer = expiryTimers.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  expiryTimers.delete(key);
}

export const useAbilityHighlightStore = create<AbilityHighlightState>((set) => ({
  keys: [],

  mark: (kind, id) => {
    const trimmed = id.trim();
    if (!trimmed) return;
    const key = highlightKey(kind, trimmed);
    // 重复安装同一个能力时重新计时，而不是被上一轮的计时器提前掐掉。
    cancelExpiry(key);
    set((state) => ({
      keys: state.keys.includes(key) ? state.keys : [...state.keys, key],
    }));
    expiryTimers.set(
      key,
      setTimeout(() => {
        expiryTimers.delete(key);
        set((state) => ({ keys: state.keys.filter((item) => item !== key) }));
      }, ABILITY_HIGHLIGHT_MS),
    );
  },

  reset: () => {
    for (const key of [...expiryTimers.keys()]) cancelExpiry(key);
    set({ keys: [] });
  },
}));

/** 标记某个能力"刚装上"。安装成功的那一刻调用，跳页与刷新列表都在这之后。 */
export function markAbilityInstalled(kind: AbilityKind, id: string): void {
  useAbilityHighlightStore.getState().mark(kind, id);
}

/**
 * 供卡片列表订阅的判定器：只订阅一次 `keys`，网格里逐张卡片调用返回的谓词。
 * （hook 不能在 `map` 里逐个调用，所以给的是谓词而不是布尔值。）
 */
export function useAbilityHighlightCheck(): (kind: AbilityKind, id: string) => boolean {
  const keys = useAbilityHighlightStore((state) => state.keys);
  return (kind, id) => keys.includes(highlightKey(kind, id));
}
