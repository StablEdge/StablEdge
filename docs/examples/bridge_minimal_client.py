"""StablEdge 桥协议最小客户端：连上本机 StablEdge，新建对话，发一句话，打印回复。

用法：python bridge_minimal_client.py 你好
只用标准库。先打开 StablEdge 并登录。协议说明见 docs/桥协议.md。
"""
import json
import os
import socket
import sys
from pathlib import Path

PROTOCOL_VERSION = "1.0.0"  # 本客户端说的协议版本
BRIDGE_FILE_VERSION = 1  # 认得的桥文件格式版本


def bridge_path():
    if os.environ.get("STABLEDGE_TUI_BRIDGE"):
        return Path(os.environ["STABLEDGE_TUI_BRIDGE"])
    if sys.platform == "win32":
        root = Path(os.environ["APPDATA"])
    elif sys.platform == "darwin":
        root = Path.home() / "Library" / "Application Support"
    else:
        root = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return root / "StablEdge" / "tui-bridge.json"


class Bridge:
    def __init__(self, port):
        self.sock = socket.create_connection(("127.0.0.1", port))
        self.lines = self.sock.makefile("r", encoding="utf-8")
        self.last_id = 0
        self.pushes = []  # 等应答时先收下的推送

    def send(self, method, params):
        self.last_id += 1
        line = json.dumps({"id": self.last_id, "method": method, "params": params})
        self.sock.sendall((line + "\n").encode("utf-8"))
        return self.last_id

    def read(self):
        line = self.lines.readline()
        if not line:
            sys.exit("StablEdge 断开了连接")
        return json.loads(line)

    def call(self, method, params):
        want = self.send(method, params)
        while True:
            msg = self.read()
            if "event" in msg:
                self.pushes.append(msg)
            elif msg.get("id") == want:
                if "error" in msg:
                    sys.exit(f"{method} 失败：{msg['error']['code']} {msg['error']['message']}")
                return msg["result"]

    def next_push(self):
        while not self.pushes:
            msg = self.read()
            if "event" in msg:  # 其余是不再关心的应答
                self.pushes.append(msg)
        return self.pushes.pop(0)


def main():
    text = " ".join(sys.argv[1:]) or "你好"
    info = json.loads(bridge_path().read_text(encoding="utf-8"))
    if info.get("version") != BRIDGE_FILE_VERSION:
        sys.exit("桥文件格式不认识，请升级本客户端")
    bridge = Bridge(info["port"])
    hello = bridge.call("hello", {"token": info["token"], "client_protocol_version": PROTOCOL_VERSION})
    if not hello["auth"].get("logged_in"):
        sys.exit("StablEdge 还没登录，请先登录")
    thread = bridge.call("threads.create", {"title": "最小客户端"})
    turn = bridge.call("turn.send", {"thread_id": thread["id"], "text": text})
    while True:
        msg = bridge.next_push()
        data = msg.get("data") or {}
        if data.get("stream_id") != turn["stream_id"]:
            continue  # 别的轮次、广播、不认识的事件：忽略
        if msg["event"] == "stream" and data.get("type") == "token":
            print(data.get("content", ""), end="", flush=True)
        elif msg["event"] == "stream" and data.get("type") == "tool_permission_request":
            bridge.send("turn.approve", {"approval_id": data["approval_id"], "approved": False})
        elif msg["event"] == "turn_end":
            print()
            if data.get("error"):
                sys.exit(f"这一轮出错：{data['error']}")
            return


if __name__ == "__main__":
    main()
