"""Local Responses API fixture for the Direct-mode hook leakage test.

The first request asks Codex to read a synthetic secret file. The second request
contains the tool result. Every request body is stored locally for assertions.
"""
from __future__ import annotations

import argparse
import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def event(kind: str, payload: dict) -> bytes:
    return f"event: {kind}\ndata: {json.dumps(payload)}\n\n".encode()


def response_stream(mode: str, placeholders: list[str] | None = None) -> bytes:
    created = event("response.created", {"type": "response.created", "response": {"id": "resp_local"}})
    if mode == "final":
        item = {
            "type": "response.output_item.done",
            "item": {
                "type": "message",
                "role": "assistant",
                "id": "msg_local",
                "content": [{"type": "output_text", "text": "done"}],
            },
        }
        done = event(
            "response.completed",
            {
                "type": "response.completed",
                "response": {
                    "id": "resp_local",
                    "usage": {
                        "input_tokens": 0,
                        "input_tokens_details": None,
                        "output_tokens": 0,
                        "output_tokens_details": None,
                        "total_tokens": 0,
                    },
                },
            },
        )
        return created + event("response.output_item.done", item) + done
    if mode == "read":
        arguments = {
            "cmd": "Get-Content -Raw secret.txt",
            "yield_time_ms": 10_000,
        }
        item = {
            "type": "function_call",
            "call_id": "call_read",
            "name": "exec_command",
            "arguments": json.dumps(arguments),
        }
    else:
        if not placeholders or len(placeholders) < 2:
            raise ValueError("the masked tool output did not contain both placeholders")
        secret_placeholder, email_placeholder = placeholders[:2]
        item = {
            "type": "function_call",
            "call_id": "call_write",
            "name": "exec_command",
            "arguments": json.dumps(
                {
                    "cmd": (
                        "Set-Content -LiteralPath restored.txt "
                        f'-Value "{secret_placeholder}`n{email_placeholder}"'
                    ),
                    "yield_time_ms": 10_000,
                }
            ),
        }
    call = {
        "type": "response.output_item.done",
        "item": item,
    }
    done = event(
        "response.completed",
        {
            "type": "response.completed",
            "response": {
                "id": "resp_local",
                "usage": {
                    "input_tokens": 0,
                    "input_tokens_details": None,
                    "output_tokens": 0,
                    "output_tokens_details": None,
                    "total_tokens": 0,
                },
            },
        },
    )
    return created + event("response.output_item.done", call) + done


class Handler(BaseHTTPRequestHandler):
    log_path: Path
    prompt_only = False

    def do_POST(self) -> None:
        length = int(self.headers.get("content-length", "0"))
        body = self.rfile.read(length)
        with self.log_path.open("ab") as log:
            log.write(body + b"\n")
            log.flush()
        parsed = json.loads(body)
        serialized = json.dumps(parsed)
        outputs = serialized.count('"type": "function_call_output"')
        if self.prompt_only:
            mode = "final"
            placeholders = None
        elif outputs == 0:
            mode = "read"
            placeholders = None
        elif outputs == 1:
            mode = "write"
            tool_output = json.dumps(
                [
                    item
                    for item in parsed.get("input", [])
                    if item.get("type") == "function_call_output"
                ]
            )
            secret_placeholder = re.search(r"PII_SECRET_\d+_[a-z2-7]{6}", tool_output)
            email_placeholder = re.search(r"PII_EMAIL_\d+_[a-z2-7]{6}", tool_output)
            placeholders = [
                secret_placeholder.group(0) if secret_placeholder else "",
                email_placeholder.group(0) if email_placeholder else "",
            ]
        else:
            mode = "final"
            placeholders = None
        payload = response_stream(mode, placeholders)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, _format: str, *_args) -> None:
        return


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port-file", required=True)
    parser.add_argument("--log", required=True)
    parser.add_argument("--prompt-only", action="store_true")
    args = parser.parse_args()
    port_file = Path(args.port_file)
    Handler.log_path = Path(args.log)
    Handler.prompt_only = args.prompt_only
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port_file.write_text(str(server.server_port), encoding="ascii")
    server.serve_forever()


if __name__ == "__main__":
    main()
