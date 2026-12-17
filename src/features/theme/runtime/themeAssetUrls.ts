/**
 * 一个主题的资源 objectURL 池：按资源哈希读字节、转 `blob:` 地址并缓存；换主题时整池
 * `revokeAll`，旧地址全部作废，正在读的也一并中止。
 *
 * 前端只把这些地址当图片 / 字体用，不发任何网络请求（方案 3.5）。
 */
import type { ThemeAssetInfo } from "../../../generated/commands";
import { readAssetArrayBuffer, readAssetBlob, type ReadChunk } from "./assetBytes";

export type AssetChunkReader = (
  hash: string,
  offset: number,
  length: number,
) => ReturnType<ReadChunk>;

export interface ThemeAssetPool {
  /** 资源登记信息；manifest 里的引用都是这些哈希。 */
  info(hash: string | null | undefined): ThemeAssetInfo | null;
  /** 取 `blob:` 地址；哈希不在包里或读失败返回 null。 */
  url(hash: string | null | undefined): Promise<string | null>;
  /** 整块字节（字体用）。 */
  buffer(hash: string): Promise<ArrayBuffer | null>;
  /** 撤销全部地址并中止未完成的读取；之后的调用都返回 null。 */
  revokeAll(): void;
  readonly revoked: boolean;
}

export function createThemeAssetPool(
  assets: readonly ThemeAssetInfo[],
  readChunk: AssetChunkReader,
  createUrl: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
  revokeUrl: (url: string) => void = (url) => URL.revokeObjectURL(url),
): ThemeAssetPool {
  const byHash = new Map(assets.map((asset) => [asset.hash, asset]));
  const urls = new Map<string, Promise<string | null>>();
  const issued: string[] = [];
  const controller = new AbortController();
  let revoked = false;

  const reader =
    (hash: string): ReadChunk =>
    (offset, length) =>
      readChunk(hash, offset, length);

  async function makeUrl(asset: ThemeAssetInfo): Promise<string | null> {
    try {
      const blob = await readAssetBlob(
        asset.bytes,
        asset.mime,
        reader(asset.hash),
        controller.signal,
      );
      if (revoked) return null;
      const url = createUrl(blob);
      issued.push(url);
      return url;
    } catch {
      return null;
    }
  }

  return {
    info(hash) {
      return hash ? (byHash.get(hash) ?? null) : null;
    },
    url(hash) {
      const asset = hash ? byHash.get(hash) : undefined;
      if (!asset || revoked) return Promise.resolve(null);
      let pending = urls.get(asset.hash);
      if (!pending) {
        pending = makeUrl(asset);
        urls.set(asset.hash, pending);
      }
      return pending;
    },
    async buffer(hash) {
      const asset = byHash.get(hash);
      if (!asset || revoked) return null;
      try {
        const out = await readAssetArrayBuffer(asset.bytes, reader(hash), controller.signal);
        return revoked ? null : out;
      } catch {
        return null;
      }
    },
    revokeAll() {
      if (revoked) return;
      revoked = true;
      controller.abort();
      for (const url of issued.splice(0)) revokeUrl(url);
      urls.clear();
    },
    get revoked() {
      return revoked;
    },
  };
}
