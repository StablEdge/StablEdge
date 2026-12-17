import { describe, expect, it } from "vitest";
import { extractJsonString as fromCards } from "../../../components/Chat/chatCards/ToolCallCards";
import { toolAction } from "../../../components/Chat/chatCards/toolCallLabels";
import { extractJsonString } from "./toolInputJson";

/** extractJsonString 下沉到 tool-activity/toolInputJson，断开 ToolCallCards ↔ toolCallLabels 的循环。 */
describe("extractJsonString 下沉为叶子模块", () => {
  it("ToolCallCards 转出的就是同一个函数", () => {
    expect(fromCards).toBe(extractJsonString);
  });

  it("整段 JSON 直接解析并去首尾空白", () => {
    expect(extractJsonString('{"action":"  read ","n":1}', "action")).toBe("read");
    expect(extractJsonString('{"n":1}', "n")).toBe("");
    expect(extractJsonString("", "action")).toBe("");
  });

  it("流式未闭合时退回正则，转义照样还原", () => {
    expect(extractJsonString('{"action_name":"查 \\"a\\" 文件","path":"D:', "action_name")).toBe(
      '查 "a" 文件',
    );
    expect(extractJsonString('{"path":"D:\\\\x', "path")).toBe("");
  });

  it("toolCallLabels 照旧用它取 action", () => {
    expect(toolAction('{"action":"search","query":"x"}')).toBe("search");
    expect(toolAction('{"action":"wait","shell_id":"s')).toBe("wait");
  });
});
