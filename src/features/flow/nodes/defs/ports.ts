/**
 * 端口声明入口：词典在 `portCatalog.ts`，本文件只做 re-export，
 * 让既有 `from "./ports"` 的节点 def 不用改路径。
 */
export { p, pList, port, PORT_CATALOG, nodePortIds, type PortId } from "./portCatalog";
