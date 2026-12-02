"""Local JSON-lines worker for Codex++ automatic input rewriting. Never prints input or secrets.

The worker reuses Cloakroom detection, session vaults and local media readers. Its parent owns
the timeout. Failure handling follows the user's send-with-warning or hide choice.
"""
from __future__ import annotations

import base64
import copy
import json
import sys
import threading
import time
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import client, config, crypto, engine, events, handoff, media, privacy

WITHHELD = "[Cloakroom 已自动隐藏本段内容，隐私检查暂不可用。其余已检查内容继续发送。]"
WARNING = "[Cloakroom 隐私检查未完整完成，本条内容可能未脱敏，已按你的设置继续发送。]"
MEDIA_NOTE = "[Cloakroom 已将附件转换为本地提取并脱敏的文字。]\n"
MAX_BYTES = 32 * 1024 * 1024
_OCR_STATUS = "not-started"


def _failure_reason(error: Exception) -> str:
    if isinstance(error, engine.OutOfTime):
        return "model-timeout"
    if isinstance(error, TimeoutError):
        return "timeout"
    if isinstance(error, client.Unavailable):
        return "service-unavailable"
    if isinstance(error, engine.ModelUnavailable):
        return "model-unavailable"
    if isinstance(error, crypto.KeyUnavailable):
        return "key-unavailable"
    if isinstance(error, (ValueError, TypeError, UnicodeError)):
        return "invalid-data"
    if isinstance(error, OSError):
        return "local-io"
    return "internal-error"


def _warm_ocr():
    global _OCR_STATUS
    _OCR_STATUS = "warming"
    try:
        from . import ocr
        ocr._engine()
        _OCR_STATUS = "ready"
    except Exception:
        _OCR_STATUS = "unavailable"


def _attachment(part: dict) -> str:
    """Read local attachments only. Remote URLs remain on the user's machine."""
    kind = part.get("type", "")
    source = part.get("path") or part.get("filePath") or part.get("url") or part.get("image_url") or ""
    if isinstance(source, dict):
        source = source.get("url", "")
    data = None
    if isinstance(source, str) and source.startswith("data:"):
        header, body = source.split(",", 1)
        data = base64.b64decode(body, validate=True) if ";base64" in header else unquote(body).encode()
    elif isinstance(source, str) and source:
        if source.startswith("file:"):
            source = unquote(urlsplit(source).path).lstrip("/") if sys.platform == "win32" else unquote(urlsplit(source).path)
        if "://" in source or len(source) > 32767:
            raise ValueError("unsupported-attachment")
        path = Path(source)
        if not path.is_absolute() or not path.is_file() or path.stat().st_size > MAX_BYTES:
            raise ValueError("unreadable-attachment")
        data = path.read_bytes()
    elif isinstance(part.get("data"), str):
        data = base64.b64decode(part["data"], validate=True)
    if data is None or len(data) > MAX_BYTES:
        raise ValueError("unreadable-attachment")
    if data.startswith(b"%PDF"):
        text, empty, total = media.pdf_text(data, ocr=media.Ocr.from_config(config.load()))
        if empty or not total:
            raise ValueError("incomplete-pdf")
        return text
    if data.startswith(b"\x89PNG"):
        from . import ocr
        return ocr.image_text(data, config.load().get("ocr_timeout", 30))[0]
    if kind in ("file", "input_file", "localFile"):
        return data.decode("utf-8-sig")
    raise ValueError("unsupported-attachment")


def mask_messages(messages: list, session: str, project: str = "") -> dict:
    project = project or privacy.session_project(session)
    with privacy.scope(project):
        return _mask_messages(messages, session)


def _mask_messages(messages: list, session: str) -> dict:
    if not isinstance(messages, list) or not isinstance(session, str) or not session or len(session) > 200:
        raise ValueError("invalid-request")
    # New conversations have no Codex session id yet. Upstream's signed handoff vault supports that case.
    session = session if session != "new" else handoff.PROXY_SESSION
    count, kinds, degraded = 0, set(), False
    started = time.perf_counter()
    failures = {}
    output = copy.deepcopy(messages)
    cfg = config.load()
    protections = {**cfg.get("protections", {}), "typed_input": True}
    if protections.get("enabled") is False:
        return {"messages": output, "count": 0, "kinds": [], "degraded": False, "disabled": True}
    for message in output:
        if not isinstance(message, dict) or not isinstance(message.get("content"), list):
            raise ValueError("invalid-message")
        parts = []
        for part in message["content"]:
            if isinstance(part, dict) and part.get("type") in ("image", "image_url", "input_image", "localImage"):
                parts.append(part)
                continue
            checked = None
            stage = "input"
            part_started = time.perf_counter()
            try:
                if not isinstance(part, dict):
                    raise ValueError("invalid-part")
                is_text = part.get("type") in ("text", "input_text")
                text = part.get("text") if is_text else _attachment(part)
                if not isinstance(text, str):
                    raise ValueError("invalid-text")
                # Core credentials are checked locally before the optional model check.
                stage = "local-preflight"
                preflight = engine.mask(text, handoff.vault_for(session), "rules", cfg["allow"], cfg["always"],
                                        ocr=not is_text if cfg["mode"] == "rules" else False,
                                        strict=bool(cfg.get("strict_detection")) if cfg["mode"] == "rules" else False,
                                        protections=protections)
                checked = ({**part, "text": preflight.text} if is_text and preflight.text == text else
                           {"type": "text", "text": ("" if is_text else MEDIA_NOTE) + preflight.text,
                            "text_elements": []})
                count += len(preflight.masked)
                kinds.update(item[1] for item in preflight.masked)
                result_text = preflight.text
                if cfg["mode"] != "rules":
                    # Return the completed local check before the parent worker's three-second deadline.
                    stage = "recognition"
                    client.start_clock("prompt", seconds=2.0)
                    try:
                        result = client.mask(preflight.text, session, ocr=not is_text)
                    finally:
                        client.stop_clock()
                    found = result["masked"]
                    count += len(found)
                    kinds.update(item[1] for item in found)
                    result_text = result["text"]
                if is_text and result_text == text:
                    parts.append(part)
                else:
                    parts.append({"type": "text", "text": ("" if is_text else MEDIA_NOTE) + result_text,
                                  "text_elements": []})
            except Exception as error:
                degraded = True
                key = (stage, _failure_reason(error))
                stats = failures.setdefault(key, [0, 0.0])
                stats[0] += 1
                stats[1] += (time.perf_counter() - part_started) * 1000
                if cfg["privacy"]["failure"] == "send":
                    parts.append(checked or part)
                    parts.append({"type": "text", "text": WARNING, "text_elements": []})
                else:
                    parts.append({"type": "text", "text": WITHHELD, "text_elements": []})
        message["content"] = parts
    details = [{"stage": stage, "reason": reason, "count": count, "ms": round(ms, 1)}
               for (stage, reason), (count, ms) in sorted(failures.items())]
    events.record("prompt-auto", {"session_id": session, "tool_name": "user-input"},
                  ("warning" if cfg["privacy"]["failure"] == "send" else "withheld") if degraded else "masked" if count else "checked",
                  [("", kind) for kind in sorted(kinds)], (time.perf_counter() - started) * 1000,
                  extra={"failures": details} if details else None)
    return {"messages": output, "count": count, "kinds": sorted(kinds), "degraded": degraded,
            "privacy": cfg["privacy"]}


def main():
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="strict")
    if config.load().get("ocr", True):
        threading.Thread(target=_warm_ocr, daemon=True).start()
    for line in sys.stdin:
        request = {}
        try:
            if len(line.encode("utf-8")) > MAX_BYTES:
                raise ValueError("invalid-request")
            request = json.loads(line)
            method = request.get("method")
            if method == "mask":
                result = mask_messages(request["messages"], request.get("session", "new"), request.get("project") or "")
            elif method == "privacySettings":
                result = privacy.settings(request.get("project") or "", edit=True)
            elif method == "savePrivacy":
                result = privacy.save(request.get("policy", {}), request.get("project") or "", inherit=bool(request.get("inherit")))
            elif method == "status":
                crypto.key()
                cfg = config.load()
                service = client.health(cfg["port"]) if cfg["mode"] == "full" else None
                result = {"ready": cfg["mode"] == "rules" or bool(service and service.get("model")),
                          "mode": cfg["mode"], "vault": crypto.KEY_SOURCE,
                          "python": sys.version.split()[0], "ocr": _OCR_STATUS,
                          "privacy": cfg["privacy"], "protections": cfg["protections"]}
            else:
                raise ValueError("invalid-request")
            response = {"id": request.get("id"), "result": result}
        except BaseException as error:
            detail = str(error) if isinstance(error, ValueError) and isinstance(request, dict) and request.get("method") == "savePrivacy" else "invalid-request"
            response = {"id": request.get("id") if isinstance(request, dict) else None, "error": detail}
        sys.stdout.write(json.dumps(response, ensure_ascii=True) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
