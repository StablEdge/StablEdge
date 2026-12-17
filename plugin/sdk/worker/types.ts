/**
 * Worker SDK 的基础类型（叶子文件，不引用同目录其它模块）。index.ts 原样 re-export；
 * net.ts 等子模块从这里取，避免反向引用 index.ts 形成循环依赖。
 */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface WorkerBlobRef {
  [key: string]: JsonValue;
  blob_id: string;
  media_type: string;
  size_bytes: number;
  filename: string | null;
  created_at: number;
}
