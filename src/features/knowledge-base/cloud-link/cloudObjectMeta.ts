/**
 * 云盘链接卡片的元数据：走 §5.11 `GET /storage/{uuid}`，在本页内缓存。
 *
 * 只缓存成功结果；失败（离线、404）不缓存，重试时重新请求。同一 uuid 的并发请求合并成一次。
 */
import { useCallback, useEffect, useState } from "react";
import {
  getStorageObjectDetail,
  type StorageObjectDetail,
} from "../../../api/storageDocumentContent";
import { classifyStorageError } from "../../../api/storageErrors";
import { CLOUD_META_CACHE_TTL_MS } from "./constants";

export type CloudMetaState =
  | { status: "loading" }
  | { status: "ready"; object: StorageObjectDetail }
  /** 404 / 403：文件已删除或无权访问，不提供重试。 */
  | { status: "inaccessible" }
  /** 离线、超时或服务端错误：提供重试。 */
  | { status: "failed" };

const LOADING: CloudMetaState = { status: "loading" };

const cache = new Map<string, { object: StorageObjectDetail; at: number }>();
const inflight = new Map<string, Promise<StorageObjectDetail>>();

export function cachedCloudObjectMeta(uuid: string): StorageObjectDetail | null {
  const hit = cache.get(uuid);
  if (!hit) return null;
  if (Date.now() - hit.at > CLOUD_META_CACHE_TTL_MS) {
    cache.delete(uuid);
    return null;
  }
  return hit.object;
}

export function fetchCloudObjectMeta(uuid: string): Promise<StorageObjectDetail> {
  const pending = inflight.get(uuid);
  if (pending) return pending;
  const request = getStorageObjectDetail(uuid)
    .then((object) => {
      cache.set(uuid, { object, at: Date.now() });
      return object;
    })
    .finally(() => inflight.delete(uuid));
  inflight.set(uuid, request);
  return request;
}

/** 测试与登出后用：清空本页缓存。 */
export function clearCloudObjectMetaCache(): void {
  cache.clear();
  inflight.clear();
}

export function classifyCloudMetaError(error: unknown): CloudMetaState {
  const kind = classifyStorageError(error);
  return kind === "not_found" || kind === "forbidden"
    ? { status: "inaccessible" }
    : { status: "failed" };
}

function initialState(uuid: string): CloudMetaState {
  const hit = cachedCloudObjectMeta(uuid);
  return hit ? { status: "ready", object: hit } : LOADING;
}

/** 卡片用：先返回 loading（调用方显示原链接文字），拿到元数据后再换成卡片。 */
export function useCloudObjectMeta(uuid: string): { state: CloudMetaState; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<CloudMetaState>(() => initialState(uuid));

  useEffect(() => {
    const hit = cachedCloudObjectMeta(uuid);
    if (hit) {
      setState({ status: "ready", object: hit });
      return undefined;
    }
    let active = true;
    setState(LOADING);
    fetchCloudObjectMeta(uuid)
      .then((object) => {
        if (active) setState({ status: "ready", object });
      })
      .catch((error: unknown) => {
        if (active) setState(classifyCloudMetaError(error));
      });
    return () => {
      active = false;
    };
  }, [uuid, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}
