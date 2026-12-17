/**
 * 助手轮里「登记给用户的图片」part 的类型名。
 *
 * Agent 用 `artifact_report` 登记的图片（设计稿 PNG 等）是交付物：在登记那一刻的位置就地出图，
 * 不进「执行过程」折叠。登记工具本身仍是隐藏工具，调用和结果照常落库、照常进历史。
 */
export const ARTIFACT_IMAGE_PART_TYPE = "artifact_image";
