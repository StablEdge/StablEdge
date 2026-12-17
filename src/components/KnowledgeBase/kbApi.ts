// 本文件不直引 `@tauri-apps/api/core`（§7.4）：请求一律经宿主代发命令，
// 宿主再走私有管道发给 sidecar。
//
// P1-5 Phase 3：sidecar HTTP 契约统一走 `@/generated/sidecar.ts` 生成类型。
// `sidecarApiCall` 薄封装改为 `sidecarFetch` 的向后兼容别名——既有调用面
// 若显式传 `T`（如 `sidecarApiCall<SidecarGet<"/api/v1/kb/tree">>`），
// 生成类型会直接约束返回值；不传 `T` 时退化成 `unknown`，编译期强制调
// 用方从生成 path / method 里取类型，不允许继续手抄 wire shape。
import { sidecarFetch } from "../../platform/sidecar";

export { sidecarFetch as sidecarApiCall };

export type {
  SidecarGet,
  SidecarPost,
  SidecarPut,
  SidecarDelete,
  SidecarPostBody,
} from "../../platform/sidecar";
