/* 暂停延迟测量（Worker 层，不发真实输入）：打印表格。宿主层（type / drag / ui_action）见 pause-latency.ps1。
 * 运行：node plugin/com.stabledge.pc-control/tests/pause-latency.mjs */
import { measureAll } from "./pause-latency-lib.mjs";

const rows = await measureAll();
console.log("| 场景 | 结果 | 暂停后输入数 | 暂停→最后一次输入 ms | 暂停→调用返回 ms | 暂停→标志写入 ms |");
console.log("|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(`| ${r.name} | ${r.code} | ${r.inputs_after} | ${r.input_after_ms ?? "无"} | ${r.return_ms} | ${r.flag_ms ?? "-"} |`);
}
