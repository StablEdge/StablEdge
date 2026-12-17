import { useSyncExternalStore } from "react";
import { THEME_ICON_KIND, THEME_ICON_URL_PREFIX, THEME_ICON_URL_UNSAFE_CHARS } from "./constants";

/**
 * 主题图标表：按图标名和按图标位两张表，由 P4 的 SkinBridge 在应用主题时整份写入。
 *
 * 所有图标组件订阅同一个模块级快照（useSyncExternalStore），没有主题图标时每次渲染只多一次
 * Map 查找；换主题时快照整体替换，订阅者只比一次引用就知道要不要重画。
 */
export type ThemeIconSource = { kind: "mask" | "image"; url: string };

export type ThemeIconTableInput = {
  byName: Readonly<Record<string, ThemeIconSource>>;
  bySlot: Readonly<Record<string, ThemeIconSource>>;
};

type ThemeIconSnapshot = {
  readonly byName: ReadonlyMap<string, ThemeIconSource>;
  readonly bySlot: ReadonlyMap<string, ThemeIconSource>;
};

const EMPTY_SNAPSHOT: ThemeIconSnapshot = Object.freeze({
  byName: new Map<string, ThemeIconSource>(),
  bySlot: new Map<string, ThemeIconSource>(),
});

let snapshot: ThemeIconSnapshot = EMPTY_SNAPSHOT;
let version = 0;
const listeners = new Set<() => void>();

/**
 * url 只收宿主资源转出来的 blob: 地址。mask 模式会把它拼进 CSS `url("…")`，引号、反斜杠、
 * 括号和空白一律拒收，防止拼出别的 CSS；按 3.5 前端只把它当图片用，不发网络请求。
 */
export function isSafeThemeIconSource(value: unknown): value is ThemeIconSource {
  if (typeof value !== "object" || value === null) return false;
  const { kind, url } = value as { kind?: unknown; url?: unknown };
  if (kind !== THEME_ICON_KIND.MASK && kind !== THEME_ICON_KIND.IMAGE) return false;
  if (typeof url !== "string" || !url.startsWith(THEME_ICON_URL_PREFIX)) return false;
  return !THEME_ICON_URL_UNSAFE_CHARS.test(url);
}

function toMap(record: Readonly<Record<string, ThemeIconSource>>): Map<string, ThemeIconSource> {
  const out = new Map<string, ThemeIconSource>();
  for (const [key, source] of Object.entries(record)) {
    if (isSafeThemeIconSource(source)) out.set(key, { kind: source.kind, url: source.url });
  }
  return out;
}

function publish(next: ThemeIconSnapshot): void {
  snapshot = next;
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** 整份替换主题图标表；不合规的条目（kind 不认识、url 不是 blob:）静默丢弃。 */
export function setThemeIcons(next: ThemeIconTableInput): void {
  const byName = toMap(next.byName);
  const bySlot = toMap(next.bySlot);
  if (byName.size === 0 && bySlot.size === 0) {
    clearThemeIcons();
    return;
  }
  publish(Object.freeze({ byName, bySlot }));
}

/** 回到无主题图标；已经是空表时不通知，避免全量图标白白重渲染一次。 */
export function clearThemeIcons(): void {
  if (snapshot === EMPTY_SNAPSHOT) return;
  publish(EMPTY_SNAPSHOT);
}

/** 当前表的版本号，每次 set / clear（实际变化时）加一；测量和调试用。 */
export function getThemeIconsVersion(): number {
  return version;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThemeIconSnapshot {
  return snapshot;
}

/** 不走 React 的查表，图标位优先于图标名。 */
export function lookupThemeIcon(name: string, slot?: string): ThemeIconSource | null {
  return resolveFrom(snapshot, name, slot);
}

function resolveFrom(
  table: ThemeIconSnapshot,
  name: string,
  slot: string | undefined,
): ThemeIconSource | null {
  if (table === EMPTY_SNAPSHOT) return null;
  if (slot !== undefined) {
    const bySlot = table.bySlot.get(slot);
    if (bySlot) return bySlot;
  }
  return table.byName.get(name) ?? null;
}

/** 订阅主题图标表；图标位优先于图标名，都没有时返回 null（渲染原 lucide 组件）。 */
export function useThemeIcon(name: string, slot?: string): ThemeIconSource | null {
  const table = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return resolveFrom(table, name, slot);
}
