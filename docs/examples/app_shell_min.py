"""StablEdge GUI 壳协议最小示例：经 stdio 拉起 app-server，发一句话，流式打印回复，遇到审批卡、提问卡问用户。

用法：python app_shell_min.py 帮我在桌面建一个 hello.txt
只用标准库。APP_SERVER 换成你机器上的命令：图形版 agent-desktop --app-server（Windows 上推荐，不弹控制台），
纯终端版 stabledge-tui app-server。协议说明见 docs/GUI壳协议.md。
"""
import json
import subprocess
import sys

APP_SERVER = ["stabledge-tui", "app-server"]
PROTOCOL_VERSION = "1.8.0"
CAPABILITY = "app_shell.v1"
EXIT_NOT_SUPPORTED = 5  # 宿主不支持壳协议（hello 应答里没有 app_shell.v1）
HOST_LOST_EVENT = "app_server.host_lost"
# stabledge-tui 是控制台程序：GUI 壳在 Windows 上拉它要加 CREATE_NO_WINDOW，否则会闪黑窗
SPAWN_FLAGS = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


class Shell:
    def __init__(self):
        self.proc = subprocess.Popen(
            APP_SERVER, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, encoding="utf-8", creationflags=SPAWN_FLAGS,
        )
        self.last_id = 0  # id 必须是非负整数，不能用字符串
        self.pending = []  # 等应答时先收下的推送（stream 可能比 turn.send 的应答先到）

    def send(self, method, params):
        self.last_id += 1
        self.proc.stdin.write(json.dumps({"id": self.last_id, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        return self.last_id

    def read(self):
        line = self.proc.stdout.readline()
        if not line:
            sys.exit(f"app-server 退出了（退出码 {self.proc.wait()}）")
        msg = json.loads(line)
        if msg.get("event") == HOST_LOST_EVENT:
            sys.exit(f"宿主断开了：{msg['data'].get('reason')}")
        return msg

    def call(self, method, params):
        want = self.send(method, params)
        while True:
            msg = self.read()
            if "event" in msg:
                self.pending.append(msg)
            elif msg.get("id") == want:
                if "error" in msg:
                    sys.exit(f"{method} 失败：{msg['error']['code']} {msg['error']['message']}")
                return msg["result"]

    def next_event(self):
        while not self.pending:
            msg = self.read()
            if "event" in msg:  # 其余是 turn.approve 之类的应答，这里不关心
                self.pending.append(msg)
        return self.pending.pop(0)


def approve(shell, data):
    print(f"\n[审批] {data['tool_name']}：{json.dumps(data.get('tool_input'), ensure_ascii=False)[:200]}")
    ok = input("允许这一次？[y/N] ").strip().lower() == "y"
    shell.send("turn.approve", {"approval_id": data["approval_id"], "approved": ok,
                                "tool_name": data["tool_name"], "scope": "once"})


def answer(shell, data):
    answers = []
    for question in data["questions"]:
        if question.get("input_kind") == "credential":
            text = ""  # 凭据不在壳里收集，留空让 Agent 换别的办法
        else:
            text = input(f"\n[提问] {question['question']} ").strip()
        answers.append({"question_id": question["id"], "selected": [], "free_text": text})
    shell.send("turn.answer", {"question_id": data["question_id"], "answers": answers})


def main():
    text = " ".join(sys.argv[1:]) or "你好"
    shell = Shell()
    hello = shell.call("hello", {"client_protocol_version": PROTOCOL_VERSION,
                                 "client_info": {"name": "app-shell-min", "version": "1"}})
    if CAPABILITY not in (hello.get("host") or {}).get("capabilities", []):
        print(f"这个 StablEdge 不支持 GUI 壳协议（没有 {CAPABILITY}），请升级", file=sys.stderr)
        sys.exit(EXIT_NOT_SUPPORTED)
    if not hello["auth"].get("logged_in"):
        sys.exit("StablEdge 还没登录，请先登录")
    thread = shell.call("threads.create", {"title": "壳协议示例"})
    turn = shell.call("turn.send", {"thread_id": thread["id"], "text": text})
    while True:
        event = shell.next_event()
        data = event.get("data") or {}
        if data.get("stream_id") != turn["stream_id"]:
            continue  # 广播、别的轮次、不认识的事件：忽略
        kind = data.get("type")
        if event["event"] == "stream" and kind == "token":
            print(data.get("content", ""), end="", flush=True)
        elif event["event"] == "stream" and kind == "tool_permission_request":
            approve(shell, data)
        elif event["event"] == "stream" and kind == "ask_user_question":
            answer(shell, data)
        elif event["event"] == "turn_end":
            print()
            if data.get("error"):
                sys.exit(f"这一轮出错：{data['error']}")
            shell.proc.stdin.close()  # 关 stdin：app-server 以退出码 0 退出；轮次没跑完时会被中止
            return


if __name__ == "__main__":
    main()
