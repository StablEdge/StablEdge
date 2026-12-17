import type { AccountMenuIconName } from "./constants";
import { ACCOUNT_MENU_CONTRIBUTION_LIMIT, ACCOUNT_MENU_ICON_NAMES } from "./constants";

export interface AccountMenuContribution {
  id: string;
  label: string;
  icon?: AccountMenuIconName;
  onSelect: () => void | Promise<void>;
}

const registry = new Map<string, AccountMenuContribution>();
const listeners = new Set<() => void>();
let snapshot: readonly AccountMenuContribution[] = Object.freeze([]);

function rebuildSnapshot(): void {
  snapshot = Object.freeze(Array.from(registry.values()));
}

function notify(): void {
  rebuildSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

function isAllowedIcon(icon: string | undefined): icon is AccountMenuIconName {
  if (icon === undefined) return false;
  return (ACCOUNT_MENU_ICON_NAMES as readonly string[]).includes(icon);
}

/**
 * 注册宿主侧账户菜单扩展项。超出上限或重复 id 时忽略后写入。
 * 本轮仅宿主声明式注册；不接 Manifest / iframe。
 */
export function registerAccountMenuContribution(contribution: AccountMenuContribution): boolean {
  const id = contribution.id.trim();
  const label = contribution.label.trim();
  if (!id || !label) return false;
  if (registry.has(id)) return false;
  if (registry.size >= ACCOUNT_MENU_CONTRIBUTION_LIMIT) return false;

  const next: AccountMenuContribution = {
    id,
    label,
    onSelect: contribution.onSelect,
  };
  if (isAllowedIcon(contribution.icon)) {
    next.icon = contribution.icon;
  }
  registry.set(id, next);
  notify();
  return true;
}

export function unregisterAccountMenuContribution(id: string): boolean {
  const removed = registry.delete(id);
  if (removed) notify();
  return removed;
}

export function listAccountMenuContributions(): readonly AccountMenuContribution[] {
  return snapshot;
}

export function clearAccountMenuContributions(): void {
  if (registry.size === 0) return;
  registry.clear();
  notify();
}

/** 供 React 订阅注册表变更（测试 / 运行时动态注册）。 */
export function subscribeAccountMenuContributions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
