/**
 * 主题图标表写入图标包装层（`shared/ui/icons` 的 `setThemeIcons`）。
 *
 * manifest 里 `icons.byName` / `icons.bySlot` 的值已是资源哈希；svg 走 mask（跟随文字色），
 * 位图走 image（原样显示）。地址来自本主题的 objectURL 池，换主题时池子整体撤销。
 */
import type { ThemeManifest } from "../../../generated/commands";
import { clearThemeIcons, setThemeIcons, type ThemeIconSource } from "../../../shared/ui/icons";
import type { ThemeAssetPool } from "./themeAssetUrls";

const SVG_MIME = "image/svg+xml";

async function resolveTable(
  table: Partial<Record<string, string>> | undefined,
  pool: ThemeAssetPool,
): Promise<Record<string, ThemeIconSource>> {
  const out: Record<string, ThemeIconSource> = {};
  if (!table) return out;
  const entries = Object.entries(table).filter((entry): entry is [string, string] => !!entry[1]);
  await Promise.all(
    entries.map(async ([key, hash]) => {
      const info = pool.info(hash);
      const url = await pool.url(hash);
      if (!info || !url) return;
      out[key] = { kind: info.mime === SVG_MIME ? "mask" : "image", url };
    }),
  );
  return out;
}

/** 装上主题图标；池子在途中被撤销（又换了主题）就什么也不写。 */
export async function applyThemeIcons(
  manifest: ThemeManifest | null,
  pool: ThemeAssetPool | null,
): Promise<void> {
  const icons = manifest?.icons;
  if (!icons || !pool) {
    clearThemeIcons();
    return;
  }
  const [byName, bySlot] = await Promise.all([
    resolveTable(icons.byName, pool),
    resolveTable(icons.bySlot, pool),
  ]);
  if (pool.revoked) return;
  setThemeIcons({ byName, bySlot });
}

export function clearAppliedThemeIcons(): void {
  clearThemeIcons();
}
