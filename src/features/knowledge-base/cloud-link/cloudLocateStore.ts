/**
 * 「在云盘中定位」的跨页请求：卡片只投递，切到知识库页由 `useCrossPageRequestNavigation`
 * 完成，切到云盘模式由 `KBPanel`、打开所在目录由 `useCloudKnowledge` 取走（各自挂载后才处理）。
 */
import { create } from "zustand";
import type { StorageCapabilities } from "../../../api/storageTypes";
import { getStorageObjectDetail } from "../../../api/storageDocumentContent";
import { logger } from "../../../platform/log";
import { CLOUD_LOCATE_MAX_DEPTH } from "./constants";

/** 与 `CloudTreePathEntry` 同形（不反向 import 旧组件目录）。 */
export interface CloudLocatePathEntry {
  uuid: string;
  name: string;
  capabilities: StorageCapabilities;
}

export interface CloudLocateRequest {
  objectUuid: string;
  parentUuid: string;
  seq: number;
}

interface CloudLocateState {
  request: CloudLocateRequest | null;
  locate: (objectUuid: string, parentUuid: string) => void;
  /** 云盘视图打开目录后清掉，避免重复处理。 */
  clear: (seq: number) => void;
}

export const useCloudLocateStore = create<CloudLocateState>((set) => ({
  request: null,
  locate: (objectUuid, parentUuid) =>
    set((s) => ({ request: { objectUuid, parentUuid, seq: (s.request?.seq ?? 0) + 1 } })),
  clear: (seq) => set((s) => (s.request?.seq === seq ? { request: null } : s)),
}));

/**
 * 沿 `parent_uuid` 向上取目录链（§5.11），返回从根到所在目录的面包屑。
 * 中途失败时返回已取到的部分（至少含所在目录），仍能打开目录列表。
 */
export async function resolveCloudFolderPath(parentUuid: string): Promise<CloudLocatePathEntry[]> {
  const chain: CloudLocatePathEntry[] = [];
  let next: string | null = parentUuid;
  for (let depth = 0; next && depth < CLOUD_LOCATE_MAX_DEPTH; depth += 1) {
    try {
      const folder = await getStorageObjectDetail(next);
      chain.unshift({ uuid: folder.uuid, name: folder.name, capabilities: folder.capabilities });
      next = folder.parent_uuid;
    } catch (error) {
      logger.warn("[cloud-link] 定位时读取上级目录失败", next, error);
      break;
    }
  }
  return chain;
}
