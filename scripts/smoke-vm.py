"""Real-VM smoke helper for scripts/smoke.sh --vm: loopback Azure Responses fake, checks and bounded stop."""
import base64
import json
import os
import random
import signal
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BRIEF = "Release smoke: run one command in the sandbox and edit README.md."
DONE = "BOARD_SMOKE_DONE: ran the command and edited README.md."
ACK = "Noted."
BASH_CALL = "call_board_smoke_bash"
EDIT_CALL = "call_board_smoke_edit"
README_ORIGINAL = "# smoke\n\nOriginal line.\n"
README_LINE = "Edited in the sandbox by release smoke."
README_EDITED = "# smoke\n\nOriginal line.\n" + README_LINE + "\n"
EXPORT_BRANCH = "smoke-export"
BASH_COMMAND = "echo SMOKE_COMMAND_OK && uname -s && pwd && git branch --show-current"
PNG_WIDTH = 1024
PNG_HEIGHT = 640
PNG_MIN_BYTES = 1536 * 1024
PNG_MAX_BYTES = 2 * 1024 * 1024
NOTES_LOG = b"smoke room files: review the screenshot.\nsecond line\n"

MCP_TIMEOUT = 30
# A cold file upload and a retained sandbox read can outlast the 30 s client default.
SLOW_MCP_TIMEOUT = 120
DETAIL_TIMEOUT = 60
GIT_TIMEOUT = 30
START_TIMEOUT = 90
# Includes the first image pull, sandbox setup and the scripted model turns.
ROOM_TIMEOUT = 600
EXPORT_TIMEOUT = 90
REPORT_TIMEOUT = 60
STOP_TIMEOUT = 35
CLOSE_WAIT = 30
KILL_WAIT = 3
MSB_TIMEOUT = 30
STOP_POLL = 0.1
POLL = 1


class Failure(Exception):
    pass


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def build_png():
    """Deterministic 1024x640 RGB PNG: filter-0 scanlines from random.Random(7), zlib level 6."""
    rng = random.Random(7)
    row_bytes = PNG_WIDTH * 3
    rows = [b"\x00" + rng.getrandbits(row_bytes * 8).to_bytes(row_bytes, "big") for _ in range(PNG_HEIGHT)]
    header = struct.pack(">IIBBBBB", PNG_WIDTH, PNG_HEIGHT, 8, 2, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", header)
        + png_chunk(b"IDAT", zlib.compress(b"".join(rows), 6))
        + png_chunk(b"IEND", b"")
    )
    if not PNG_MIN_BYTES < len(png) < PNG_MAX_BYTES:
        raise Failure("smoke PNG is %d bytes, outside (%d, %d)" % (len(png), PNG_MIN_BYTES, PNG_MAX_BYTES))
    return png


def image_png_bytes(content):
    """The single PNG image content block's decoded bytes, or a failure naming what was wrong."""
    blocks = [block for block in content or [] if isinstance(block, dict) and block.get("type") == "image"]
    if len(blocks) != 1:
        raise Failure("expected one image content block, got %r" % (content,))
    block = blocks[0]
    if block.get("mimeType") != "image/png":
        raise Failure("image content mimeType was %r, expected image/png" % block.get("mimeType"))
    try:
        return base64.b64decode(block.get("data") or "", validate=True)
    except Exception as error:
        raise Failure("image content data isn't valid base64: %s" % error)


class Model:
    """Three scripted Responses turns: bash, edit, final answer; later follow-ups get a short ack."""

    def __init__(self, board):
        self.board = board
        self.lock = threading.Lock()
        self.turns = 0
        self.error = None

    def fail(self, message):
        self.error = message
        raise Failure(message)

    def plan(self, request):
        with self.lock:
            self.turns += 1
            n = self.turns
            text = json.dumps(request.get("input"), ensure_ascii=False)
            if n == 1:
                if BRIEF not in text:
                    self.fail("first model request doesn't contain the room brief")
                return "call", "bash", BASH_CALL, {"command": BASH_COMMAND, "timeout": 30}
            if n == 2:
                output = tool_output(request, BASH_CALL)
                branch = "board/%s/room-1" % self.board
                missing = [m for m in ("SMOKE_COMMAND_OK", "Linux", "/work", branch) if m not in output]
                if missing:
                    self.fail("bash tool result is missing %s; got %r" % (missing, output[:300]))
                return "call", "edit", EDIT_CALL, {
                    "path": "README.md",
                    "edits": [{"oldText": "Original line.\n", "newText": "Original line.\n" + README_LINE + "\n"}],
                }
            if n == 3:
                output = tool_output(request, EDIT_CALL)
                if "Successfully replaced" not in output or "README.md" not in output:
                    self.fail("edit tool failed: %r" % output[:300])
                return "text", DONE
            return "text", ACK


def tool_output(request, call_id):
    for item in request.get("input") or []:
        if isinstance(item, dict) and item.get("type") == "function_call_output" and item.get("call_id") == call_id:
            value = item.get("output")
            if isinstance(value, str):
                return value
            if isinstance(value, list):
                return "\n".join(part.get("text", "") for part in value if isinstance(part, dict))
    return ""


def call_events(n, name, call_id, arguments):
    args = json.dumps(arguments, separators=(",", ":"))
    item = {
        "id": "fc_%s_%d" % (name, n),
        "type": "function_call",
        "call_id": call_id,
        "name": name,
        "arguments": args,
        "status": "completed",
    }
    partial = dict(item, arguments="", status="in_progress")
    return [
        {"type": "response.created", "response": {"id": "resp_%d" % n}},
        {"type": "response.output_item.added", "output_index": 0, "item": partial},
        {"type": "response.function_call_arguments.delta", "output_index": 0, "item_id": item["id"], "delta": args},
        {"type": "response.function_call_arguments.done", "output_index": 0, "item_id": item["id"], "arguments": args},
        {"type": "response.output_item.done", "output_index": 0, "item": item},
        {"type": "response.completed", "response": {"id": "resp_%d" % n, "status": "completed", "output": [item]}},
    ]


def text_events(n, text):
    item_id = "msg_%d" % n
    item = {
        "id": item_id,
        "type": "message",
        "role": "assistant",
        "status": "completed",
        "content": [{"type": "output_text", "text": text, "annotations": []}],
    }
    return [
        {"type": "response.created", "response": {"id": "resp_%d" % n}},
        {
            "type": "response.output_item.added",
            "output_index": 0,
            "item": {"id": item_id, "type": "message", "role": "assistant", "status": "in_progress", "content": []},
        },
        {"type": "response.output_text.delta", "output_index": 0, "content_index": 0, "item_id": item_id, "delta": text},
        {"type": "response.output_text.done", "output_index": 0, "content_index": 0, "item_id": item_id, "text": text},
        {"type": "response.output_item.done", "output_index": 0, "item": item},
        {"type": "response.completed", "response": {"id": "resp_%d" % n, "status": "completed", "output": [item]}},
    ]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, events):
        body = "".join("data: %s\n\n" % json.dumps(event) for event in events).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass

    def failed(self, message):
        self.reply([{"type": "response.failed", "response": {"status": "failed", "error": {"message": message}}}])

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path != "/responses" or self.headers.get("api-key") != "smoke":
            message = "unexpected model request %s with api-key %r" % (self.path, self.headers.get("api-key"))
            self.server.model.error = message
            self.failed(message)
            return
        try:
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            request = json.loads(raw)
            plan = self.server.model.plan(request)
        except Failure as error:
            self.failed(str(error))
            return
        except Exception as error:
            message = "local model fake error: %s" % error
            self.server.model.error = message
            self.failed(message)
            return
        n = self.server.model.turns
        if plan[0] == "call":
            events = call_events(n, plan[1], plan[2], plan[3])
        else:
            events = text_events(n, plan[1])
        self.reply(events)


def start_model(board):
    model = Model(board)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    server.model = model
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True).start()
    return model, server.server_address[1]


class Smoke:
    def __init__(self, argv):
        self.board = Path(argv[1])
        self.scratch = Path(argv[2])
        self.name = argv[3]
        self.repo = self.scratch / "repo"
        self.home = self.scratch / "home"
        self.msb_home = self.scratch / "msb-home"
        self.mcp_url = ""
        self.base_url = ""
        self.last_room = ""
        self.git_env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": str(self.home),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_TERMINAL_PROMPT": "0",
        }

    def git(self, *args):
        result = subprocess.run(
            ["git", *args], cwd=self.repo, env=self.git_env, capture_output=True, text=True, timeout=GIT_TIMEOUT
        )
        if result.returncode != 0:
            raise Failure("git %s failed: %s" % (" ".join(args), result.stderr.strip()))
        return result.stdout

    def setup_repo(self):
        self.repo.mkdir(parents=True)
        self.home.mkdir(parents=True, exist_ok=True)
        self.msb_home.mkdir(parents=True, exist_ok=True)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Smoke Developer")
        self.git("config", "user.email", "smoke@localhost")
        self.git("config", "core.autocrlf", "false")
        (self.repo / "README.md").write_text(README_ORIGINAL, encoding="utf-8")
        (self.repo / "board.yaml").write_text(
            "name: %s\nmanager:\n  model: azure/gpt-4.1\n  thinking: off\nworkers: {}\n"
            "sandbox:\n  image: node:24\n  resources: { cpus: 1, memory: 1GiB, disk: 4GiB }\n" % self.name,
            encoding="utf-8",
        )
        self.git("add", "README.md", "board.yaml")
        self.git("commit", "-q", "-m", "smoke")
        return self.git("rev-parse", "HEAD").strip()

    def board_env(self, port):
        env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": str(self.home),
            "TMPDIR": os.environ.get("TMPDIR", "/tmp"),
            "BOARD_HOME": str(self.home),
            "MSB_HOME": str(self.msb_home),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": "/dev/null",
            "AZURE_OPENAI_BASE_URL": "http://127.0.0.1:%d" % port,
            "AZURE_OPENAI_API_KEY": "smoke",
            "NO_PROXY": "127.0.0.1,localhost",
            "no_proxy": "127.0.0.1,localhost",
        }
        if os.environ.get("LANG"):
            env["LANG"] = os.environ["LANG"]
        return env

    def run_board(self, env, *args, timeout):
        return subprocess.run(
            [str(self.board), *args], cwd=self.repo, env=env, capture_output=True, text=True, timeout=timeout
        )

    def start_board(self, env):
        started = self.run_board(env, "start", ".", timeout=START_TIMEOUT)
        if started.returncode != 0:
            raise Failure("board start failed:\n%s\n%s" % (started.stdout.strip(), started.stderr.strip()))
        for line in started.stdout.splitlines():
            if line.startswith("MCP: "):
                self.mcp_url = line[len("MCP: ") :].strip()
        if not self.mcp_url.startswith("http://127.0.0.1:") or not self.mcp_url.endswith("/mcp"):
            raise Failure("Board MCP URL isn't loopback: %r" % self.mcp_url)
        self.base_url = self.mcp_url[: -len("/mcp")]
        status = self.run_board(env, "status", self.name, timeout=15)
        if status.returncode != 0:
            raise Failure("board status failed:\n%s\n%s" % (status.stdout.strip(), status.stderr.strip()))
        print(status.stdout.strip())

    def mcp_full(self, tool, arguments, timeout=MCP_TIMEOUT):
        payload = json.dumps(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}
        ).encode("utf-8")
        request = urllib.request.Request(
            self.mcp_url,
            data=payload,
            headers={"content-type": "application/json", "accept": "application/json, text/event-stream"},
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raise Failure("MCP %s failed: HTTP %s %s" % (tool, error.code, error.read().decode("utf-8", "replace")))
        message = None
        for line in body.splitlines():
            if line.startswith("data:"):
                message = json.loads(line[len("data:") :])
        if message is None:
            message = json.loads(body)
        if "error" in message:
            raise Failure("MCP %s error: %s" % (tool, message["error"]))
        return message.get("result") or {}

    def mcp(self, tool, arguments, timeout=MCP_TIMEOUT):
        result = self.mcp_full(tool, arguments, timeout)
        text = "\n".join(block.get("text", "") for block in result.get("content") or [])
        if result.get("isError"):
            raise Failure("MCP %s refused: %s" % (tool, text))
        return text

    def png_read(self, path):
        """The PNG image read's bytes, or its refusal text when the tool refused."""
        result = self.mcp_full("sandbox_read", {"room": 1, "path": path}, SLOW_MCP_TIMEOUT)
        if result.get("isError"):
            return None, "\n".join(block.get("text", "") for block in result.get("content") or [])
        return image_png_bytes(result.get("content")), ""

    def changes(self, path=None):
        params = {"kind": "changes", "room": 1} if path is None else {"kind": "patch", "room": 1, "path": path}
        token = (self.home / "workspaces" / self.name / "token").read_text(encoding="utf-8").strip()
        request = urllib.request.Request(
            "%s/board/detail?%s" % (self.base_url, urllib.parse.urlencode(params)),
            headers={"authorization": "Bearer %s" % token},
        )
        try:
            with urllib.request.urlopen(request, timeout=DETAIL_TIMEOUT) as response:
                line = response.readline()
        except urllib.error.HTTPError as error:
            raise Failure("Changes read failed: HTTP %s %s" % (error.code, error.read().decode("utf-8", "replace")))
        if not line:
            raise Failure("Changes detail closed without a snapshot")
        value = json.loads(line)
        if isinstance(value, dict) and set(value) == {"error"}:
            raise Failure("Changes read error: %s" % value["error"])
        return value

    def wait(self, model, seconds, doing, check):
        deadline = time.monotonic() + seconds
        while True:
            if model.error:
                raise Failure("local model fake: %s" % model.error)
            if check():
                return
            if time.monotonic() >= deadline:
                raise Failure("timed out after %ds waiting for %s" % (seconds, doing))
            time.sleep(POLL)

    def ctx(self):
        if self.last_room:
            print("Last room_read:\n%s" % self.last_room, file=sys.stderr)
        log = self.home / "workspaces" / self.name / "board.log"
        if log.exists():
            print("board.log tail:\n%s" % "\n".join(log.read_text(errors="replace").splitlines()[-30:]), file=sys.stderr)

    def run(self):
        base = self.setup_repo()
        model, port = start_model(self.name)
        env = self.board_env(port)
        print("Local model fake: http://127.0.0.1:%d (Azure Responses protocol, loopback only)." % port)
        try:
            self.start_board(env)
            if "Opened room #1." not in self.mcp("room_create", {"message": BRIEF}):
                raise Failure("room_create didn't open room #1")
            print("Opened room #1; waiting for its VM and manager to finish.")

            def idle():
                self.last_room = self.mcp("room_read", {"room": 1})
                if "sandbox failed" in self.last_room:
                    raise Failure("room sandbox failed to start:\n%s" % self.last_room)
                return "(open, idle)" in self.last_room and DONE in self.last_room

            self.wait(model, ROOM_TIMEOUT, "room #1 command, edit and idle", idle)
            if model.turns != 3:
                raise Failure("expected 3 model turns, got %d" % model.turns)
            print("Room #1 idle after bash ran in /work and edit changed README.md.")

            changed = self.changes()
            expected = [{"path": "README.md", "status": "M", "added": 1, "removed": 0}]
            diff = changed.get("diff") or {}
            if changed.get("base") != base or diff.get("files") != expected:
                raise Failure("Changes wasn't README.md +1 -0 against %s: %s" % (base[:7], changed))
            if diff.get("added") != 1 or diff.get("removed") != 0:
                raise Failure("Changes counts weren't +1 -0: %s" % diff)
            selected = self.changes("README.md")
            file = selected.get("file") or {}
            if "+" + README_LINE not in (file.get("patch") or "") or file.get("text") != README_EDITED:
                raise Failure("README.md changes patch/text didn't match: %s" % file)
            print("Changes detail: README.md M +1 -0 (base %s)." % base[:7])

            reply = self.mcp("sandbox_export", {"room": 1, "branch": EXPORT_BRANCH})
            if ("Exporting #1's work to %s." % EXPORT_BRANCH) not in reply:
                raise Failure("sandbox_export answered: %s" % reply)

            def exported():
                ref = subprocess.run(
                    ["git", "show-ref", "--verify", "--quiet", "refs/heads/%s" % EXPORT_BRANCH],
                    cwd=self.repo,
                    env=self.git_env,
                    timeout=GIT_TIMEOUT,
                )
                return ref.returncode == 0

            self.wait(model, EXPORT_TIMEOUT, "scratch branch %s" % EXPORT_BRANCH, exported)
            if self.git("show", "%s:README.md" % EXPORT_BRANCH) != README_EDITED:
                raise Failure("exported README.md doesn't match the edit")
            if self.git("rev-parse", "HEAD").strip() != base or self.git("status", "--porcelain").strip():
                raise Failure("export changed the scratch repository's HEAD or worktree")
            print("Exported room #1 to scratch branch %s and verified README.md." % EXPORT_BRANCH)

            report = "Room #1's work is on %s." % EXPORT_BRANCH

            def reported():
                history = self.mcp("room_read", {"room": 1, "limit": 20})
                self.last_room = self.mcp("room_read", {"room": 1})
                return report in history and "(open, idle)" in self.last_room and ACK in self.last_room

            self.wait(model, REPORT_TIMEOUT, "export report and idle room", reported)

            png = build_png()
            notes = NOTES_LOG
            print("Built room files: shot.png (%d bytes) and notes.log (%d bytes)." % (len(png), len(notes)))
            reply = self.mcp(
                "room_send",
                {
                    "room": 1,
                    "message": "Files for review",
                    "files": [
                        {"filename": "shot.png", "data": base64.b64encode(png).decode("ascii")},
                        {"filename": "notes.log", "data": base64.b64encode(notes).decode("ascii")},
                    ],
                },
                SLOW_MCP_TIMEOUT,
            )
            expected_reply = "Sent to #1. Files: /var/lib/board/shot.png, /var/lib/board/notes.log"
            if reply != expected_reply:
                raise Failure("room_send files answered %r, expected %r" % (reply, expected_reply))

            def files_delivered():
                history = self.mcp("room_read", {"room": 1, "limit": 30})
                self.last_room = self.mcp("room_read", {"room": 1})
                return (
                    "Files (sandbox paths):" in history
                    and "- /var/lib/board/shot.png (" in history
                    and "- /var/lib/board/notes.log (" in history
                    and "(open, idle)" in self.last_room
                    and model.turns >= 5
                )

            self.wait(model, REPORT_TIMEOUT, "uploaded room files message and idle room", files_delivered)
            print("Room files message delivered with sandbox paths and room idle.")

            changed = self.changes()
            diff = changed.get("diff") or {}
            if (
                changed.get("base") != base
                or diff.get("files") != expected
                or diff.get("added") != 1
                or diff.get("removed") != 0
            ):
                raise Failure("Changes after room files wasn't exactly README.md +1 -0: %s" % changed)
            print("Changes detail still lists exactly README.md after uploading room files.")

            reply = self.mcp("sandbox_export", {"room": 1, "branch": EXPORT_BRANCH})
            if ("Exporting #1's work to %s." % EXPORT_BRANCH) not in reply:
                raise Failure("second sandbox_export answered: %s" % reply)

            def reported_again():
                history = self.mcp("room_read", {"room": 1, "limit": 30})
                self.last_room = self.mcp("room_read", {"room": 1})
                return history.count(report) >= 2 and "(open, idle)" in self.last_room and model.turns >= 6

            self.wait(model, REPORT_TIMEOUT, "second export report and idle room", reported_again)
            tree = self.git("ls-tree", "-r", "--name-only", EXPORT_BRANCH).splitlines()
            uploaded = [name for name in tree if name in ("shot.png", "notes.log") or name.startswith("var/")]
            if uploaded or "README.md" not in tree:
                raise Failure("second export tree carried uploaded files or lost README.md: %s" % tree)
            print("Second export to %s still carries no room file." % EXPORT_BRANCH)

            log_text = self.mcp(
                "sandbox_read", {"room": 1, "path": "/var/lib/board/notes.log"}, SLOW_MCP_TIMEOUT
            )
            if log_text != notes.decode("utf-8"):
                raise Failure("sandbox_read notes.log returned %r" % log_text)
            png_back, refusal = self.png_read("/var/lib/board/shot.png")
            if png_back is None:
                raise Failure("sandbox_read shot.png refused: %s" % refusal)
            if png_back != png:
                raise Failure("sandbox_read shot.png returned %d bytes that differ from %d" % (len(png_back), len(png)))
            print("sandbox_read returned notes.log exactly and shot.png byte-for-byte (%d bytes)." % len(png_back))

            reply = self.mcp("room_close", {"room": 1})
            if "Closed #1." not in reply:
                raise Failure("room_close answered: %s" % reply)

            def closed_room():
                self.last_room = self.mcp("room_read", {"room": 1})
                return "(closed)" in self.last_room

            self.wait(model, REPORT_TIMEOUT, "room #1 closed", closed_room)
            retained = {}

            def retained_read():
                data, failure = self.png_read("/var/lib/board/shot.png")
                if data is None:
                    if "is closing" in failure:
                        return False
                    raise Failure("sandbox_read after close refused: %s" % failure)
                retained["png"] = data
                return True

            self.wait(model, START_TIMEOUT, "closed room retained sandbox read", retained_read)
            if retained["png"] != png:
                raise Failure(
                    "closed room's sandbox returned %d bytes for shot.png that differ from %d"
                    % (len(retained["png"]), len(png))
                )
            print("Closed room's retained sandbox read shot.png byte-for-byte (%d bytes)." % len(retained["png"]))
            print("Real-VM release smoke passed.")
        except Failure:
            self.ctx()
            raise


def read_pid(pid_file):
    try:
        pid = int(pid_file.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None
    return pid if pid > 0 else None


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    stat = Path("/proc/%d/stat" % pid)
    if stat.exists():
        try:
            if stat.read_text(encoding="utf-8").rsplit(")", 1)[1].split()[0] == "Z":
                return False
        except (OSError, IndexError):
            pass
        return True
    # macOS has no /proc: a zombie still answers kill(pid, 0) until its parent reaps it.
    try:
        result = subprocess.run(
            ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True, timeout=5
        )
        if result.stdout.strip().startswith("Z"):
            return False
    except (OSError, subprocess.TimeoutExpired):
        pass
    return True


def remove_room_vm(board, scratch, name, env):
    msb = Path(board).parent / "runtime" / "bin" / "msb"
    try:
        root = scratch.resolve()
        state = (scratch / "msb-home").resolve()
        if (
            os.path.commonpath([str(root), str(state)]) != str(root)
            or state == root
            or not msb.is_file()
            or not os.access(str(msb), os.X_OK)
        ):
            return False
    except (OSError, ValueError):
        return False
    room = "%s-room-1" % name
    try:
        result = subprocess.run(
            [str(msb), "remove", "--force", room], cwd=str(scratch), env=env, capture_output=True, text=True,
            timeout=MSB_TIMEOUT,
        )
    except (subprocess.TimeoutExpired, OSError):
        return False
    output = result.stdout + result.stderr
    return result.returncode == 0 or ("sandbox not found" in output and room in output)


def stop_board(board, scratch, name):
    scratch = Path(scratch)
    home = scratch / "home"
    env = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": str(home),
        "TMPDIR": os.environ.get("TMPDIR", "/tmp"),
        "BOARD_HOME": str(home),
        "MSB_HOME": str(scratch / "msb-home"),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": "/dev/null",
    }
    pid_file = home / "workspaces" / name / "pid"
    if not pid_file.exists():
        return True
    cwd = scratch / "repo" if (scratch / "repo").exists() else scratch
    try:
        subprocess.run(
            [str(board), "stop", name], cwd=str(cwd), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=STOP_TIMEOUT,
        )
    except (subprocess.TimeoutExpired, OSError):
        pass
    deadline = time.monotonic() + CLOSE_WAIT
    while pid_file.exists() and time.monotonic() < deadline:
        pid = read_pid(pid_file)
        if pid is not None and not alive(pid):
            break
        time.sleep(STOP_POLL)
    if not pid_file.exists():
        return True
    pid = read_pid(pid_file)
    if pid is None:
        return False
    if alive(pid):
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except OSError:
            return False
        deadline = time.monotonic() + KILL_WAIT
        while alive(pid) and time.monotonic() < deadline:
            time.sleep(STOP_POLL)
        if alive(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except OSError:
                return False
            deadline = time.monotonic() + KILL_WAIT
            while alive(pid) and time.monotonic() < deadline:
                time.sleep(STOP_POLL)
        if alive(pid):
            return False
    return remove_room_vm(board, scratch, name, env)


def main():
    if sys.argv[1:2] == ["--stop"]:
        return 0 if stop_board(sys.argv[2], sys.argv[3], sys.argv[4]) else 1
    smoke = Smoke(sys.argv)
    try:
        smoke.run()
    except Failure as error:
        print("smoke: %s" % error, file=sys.stderr)
        return 1
    except subprocess.TimeoutExpired as error:
        print("smoke: command timed out: %s" % error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
