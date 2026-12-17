import { describe, expect, it } from "vitest";
import { flowToTaskGraph, taskGraphToFlow, taskGraphTopoTypes } from "./graphAdapter";
import type { TaskGraph } from "./types";

const GRAPH: TaskGraph = {
  nodes: [
    { type: "start", id: "start" },
    {
      type: "script",
      id: "script_main",
      config: {
        runtime: "python",
        scriptFile: "script_main.py",
        args: ["--v"],
        env: {},
        scopeDir: "D:/work",
        timeoutSecs: 120,
      },
    },
    {
      type: "llm",
      id: "llm_1",
      config: {
        model: "",
        prompt: "总结 {{stdout}}",
        systemPrompt: "你是助手",
        outputFormat: "text",
        temperature: null,
      },
    },
    { type: "notify", id: "notify_1", config: { title: "done", body: "" } },
    { type: "end", id: "end" },
  ],
  edges: [
    { from: "start", fromPort: "trigger", to: "script_main", toPort: "trigger" },
    { from: "script_main", fromPort: "stdout", to: "llm_1", toPort: "context" },
    { from: "llm_1", fromPort: "text", to: "notify_1", toPort: "input" },
    { from: "notify_1", fromPort: "trigger", to: "end", toPort: "result" },
  ],
  layout: {},
};

describe("taskGraphToFlow", () => {
  it("生成画布节点：handle / 拓扑分层坐标 / start-end 不可删", () => {
    const { nodes, edges } = taskGraphToFlow(GRAPH);

    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.get("start")!.deletable).toBe(false);
    expect(byId.get("end")!.deletable).toBe(false);
    expect(byId.get("script_main")!.deletable).toBe(true);

    // 链式图：x 坐标随拓扑层级严格递增。
    const xs = ["start", "script_main", "llm_1", "notify_1", "end"].map(
      (id) => byId.get(id)!.position.x,
    );
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]).toBeGreaterThan(xs[i - 1]);

    const e = edges.find((x) => x.source === "script_main")!;
    expect(e.sourceHandle).toBe("stdout");
    expect(e.targetHandle).toBe("context");
    expect(e.type).toBe("dataFlowEdge");
  });

  it("通用节点 wire config 换形为 runner 形状（snake_case）", () => {
    const { nodes } = taskGraphToFlow(GRAPH);
    const llm = nodes.find((n) => n.id === "llm_1")!;
    expect(llm.data.config.system_prompt).toBe("你是助手");
    expect(llm.data.config.output_format).toBe("text");
    expect(llm.data.config.systemPrompt).toBeUndefined();
  });

  it("持久化 start.fields 并按动态输出端口恢复边类型", () => {
    const graph: TaskGraph = {
      nodes: [
        {
          type: "start",
          id: "start",
          config: {
            fields: [
              {
                id: "topic",
                label: "Topic",
                type: "text",
                required: true,
                defaultValue: "",
              },
            ],
          },
        },
        { type: "end", id: "end" },
      ],
      edges: [{ from: "start", fromPort: "topic", to: "end", toPort: "result" }],
      layout: {},
    };
    const flow = taskGraphToFlow(graph);
    expect(flow.edges[0].data?.dataType).toBe("text");
    expect(flowToTaskGraph(flow.nodes, flow.edges).nodes[0]).toEqual(graph.nodes[0]);
  });
});

describe("flowToTaskGraph", () => {
  it("与 taskGraphToFlow 双向往返保持 wire 形状", () => {
    const { nodes, edges } = taskGraphToFlow(GRAPH);
    const back = flowToTaskGraph(nodes, edges);

    expect(back.nodes.map((n) => n.id)).toEqual(GRAPH.nodes.map((n) => n.id));
    expect(back.edges).toEqual(GRAPH.edges);

    const llm = back.nodes.find((n) => n.id === "llm_1");
    expect(llm && llm.type === "llm" ? llm.config.systemPrompt : null).toBe("你是助手");
    const script = back.nodes.find((n) => n.id === "script_main");
    expect(script && script.type === "script" ? script.config.scopeDir : null).toBe("D:/work");
  });

  it("把画布坐标写入 layout，再打开时不再打回拓扑直排", () => {
    const { nodes, edges } = taskGraphToFlow(GRAPH);
    const start = nodes.find((node) => node.id === "start")!;
    start.position = { x: 12, y: 34 };
    const saved = flowToTaskGraph(nodes, edges);
    expect(saved.layout?.start).toEqual({ x: 12, y: 34 });

    const reopened = taskGraphToFlow(saved);
    expect(reopened.nodes.find((node) => node.id === "start")!.position).toEqual({ x: 12, y: 34 });
  });

  it("剥离画布暂存键（sourceDraft / argsDraft）", () => {
    const { nodes, edges } = taskGraphToFlow(GRAPH);
    const script = nodes.find((n) => n.id === "script_main")!;
    script.data.config.sourceDraft = "print('hi')";
    script.data.config.argsDraft = "--v";

    const back = flowToTaskGraph(nodes, edges);
    const node = back.nodes.find((n) => n.id === "script_main")!;
    expect(node.type === "script" && "sourceDraft" in node.config).toBe(false);
  });

  it("媒体生成节点配置按 camelCase wire 形状双向往返", () => {
    const graph = {
      nodes: [
        { type: "start", id: "start", config: { fields: [] } },
        {
          type: "image_gen",
          id: "image",
          config: {
            outputDir: "D:/exports",
            prompt: "mountain",
            modelKey: null,
            timeoutSecs: 600,
          },
        },
        {
          type: "video_gen",
          id: "video",
          config: {
            outputDir: "D:/exports",
            prompt: "slow pan",
            modelKey: null,
            aspectRatio: "16:9",
            durationSec: 5,
            timeoutSecs: 1800,
          },
        },
        { type: "end", id: "end" },
      ],
      edges: [],
      layout: {},
    } as TaskGraph;

    const flow = taskGraphToFlow(graph);
    expect(flow.nodes.find((node) => node.id === "image")?.data.config.output_dir).toBe(
      "D:/exports",
    );
    expect(flow.nodes.find((node) => node.id === "video")?.data.config.aspect_ratio).toBe("16:9");
    expect(flowToTaskGraph(flow.nodes, flow.edges).nodes).toEqual(graph.nodes);
  });
});

describe("taskGraphTopoTypes", () => {
  it("按拓扑序输出节点类型链（列表预览条）", () => {
    expect(taskGraphTopoTypes(GRAPH)).toEqual(["start", "script", "llm", "notify", "end"]);
  });
});
