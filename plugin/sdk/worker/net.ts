/** `host.net.fetch` 的请求 / 响应类型。从 index.ts 挪出（行数上限），index 原样 re-export。 */
import type { JsonValue, WorkerBlobRef } from "./types";

export interface WorkerNetFetchRequest {
  url: string;
  method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  body_base64?: string;
  body_encoding?: "utf8" | "base64" | "binary_base64";
  timeout_ms?: number;
  max_bytes?: number;
  response_type?: "text" | "json" | "base64" | "blob";
  file_name?: string;
  credential_refs?: string[];
}

export type WorkerNetFetchResponse =
  | {
      [key: string]: JsonValue;
      status: number;
      headers: Record<string, string>;
      body_type: "text";
      body: string;
    }
  | {
      [key: string]: JsonValue;
      status: number;
      headers: Record<string, string>;
      body_type: "json";
      body: JsonValue;
    }
  | {
      [key: string]: JsonValue;
      status: number;
      headers: Record<string, string>;
      body_type: "base64";
      body: string;
    }
  | {
      [key: string]: JsonValue;
      status: number;
      headers: Record<string, string>;
      body_type: "blob_ref";
      blob: WorkerBlobRef;
    };
