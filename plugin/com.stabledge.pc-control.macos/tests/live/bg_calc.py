#!/usr/bin/env python3
"""后台点击真机冒烟（计算器，SwiftUI，被前台窗口遮挡）：点 7 + 8 =，读显示为 15；前台与真实光标不变。
同时检查软件光标浮层出现在屏幕上、且不进截图。用法：python3 tests/bg_calc.py [pc-host]
"""
import json, subprocess, sys, time

HOST = sys.argv[1] if len(sys.argv) > 1 else "payload/worker/pc-host"
PROBE = "/tmp/pc-probe"


def probe():
    return json.loads(subprocess.run([PROBE], capture_output=True, text=True, timeout=10).stdout)


p = subprocess.Popen([HOST], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
p.stdout.readline()


def call(op, **a):
    p.stdin.write(json.dumps({"id": 1, "op": op, "args": a}) + "\n")
    p.stdin.flush()
    return json.loads(p.stdout.readline())


def cursor_window_onscreen():
    import os
    env = dict(os.environ, PROBE_PID=str(p.pid))
    return json.loads(subprocess.run([PROBE], capture_output=True, text=True, env=env).stdout)["overlay"]


front0, mouse0 = probe()["bundle"], probe()["mouse"]
btns = {m.get("aid"): m["box"] for m in call("ui_find", app="Calculator", role="AXButton", max_results=40)["result"]["matches"]}
res = []
for aid in ["AllClear", "Seven", "Add", "Eight", "Equals"]:
    b = btns[aid]
    r = call("click", app="Calculator", x=b[0] + b[2] // 2, y=b[1] + b[3] // 2, mode="background")
    res.append(r.get("result", {}).get("method") or r.get("error"))
    time.sleep(0.35)
overlay = cursor_window_onscreen()
shown = [m["name"] for m in call("ui_find", app="Calculator", role="AXStaticText", max_results=5)["result"]["matches"]]
print("methods:", res)
print("display:", shown)
print("PASS" if overlay else "FAIL", "软件光标浮层在屏上", overlay)
pr = probe()
print("PASS" if any("15" in s for s in shown) else "FAIL", "计算结果 15")
print("PASS" if pr["bundle"] == front0 else "FAIL", "前台不变", pr["bundle"])
print("PASS" if pr["mouse"] == mouse0 else "FAIL", "真实光标不动", pr["mouse"])
p.stdin.close()
