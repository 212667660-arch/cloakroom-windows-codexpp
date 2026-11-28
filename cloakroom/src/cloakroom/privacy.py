"""User-selected protection levels and encrypted per-project rules."""
from __future__ import annotations

import contextlib
import contextvars
import base64
import hashlib
import ipaddress
import json
import os
import re
from pathlib import Path

from . import config, crypto, rules, safe, store

LEVELS = {"highest": "最高严格", "medium": "中等保护", "lowest": "最低严格"}
TYPES = ("PERSON", "EMAIL", "PHONE", "ADDRESS", "USERNAME", "DATE", "ACCOUNT", "CARD",
         "SSN", "IBAN", "BANK", "URL", "IP", "DOMAIN", "PATH")
CORE = {"SECRET", "PASSWORD"}
_PROJECT = contextvars.ContextVar("cloakroom_project", default="")


def project_key(project: str = "") -> str:
    if not project:
        return ""
    if not isinstance(project, str) or not Path(project).is_absolute():
        raise ValueError("项目目录必须是绝对路径")
    return os.path.normcase(str(Path(project).resolve()))


@contextlib.contextmanager
def scope(project: str = ""):
    marker = _PROJECT.set(project_key(project))
    try:
        yield
    finally:
        _PROJECT.reset(marker)


def current_project() -> str:
    return _PROJECT.get()


def session_project(session: str) -> str:
    path = config.HOME / "privacy-projects" / config.safe_name(session)
    return crypto.decrypt(path.read_bytes()).decode("utf-8") if path.exists() else ""


def note_session(session: str, project: str):
    project = project_key(project)
    if project and session_project(session) != project:
        path = config.private_dir("privacy-projects") / config.safe_name(session)
        store.write_atomic(path, crypto.encrypt(project.encode("utf-8")))


def _load() -> dict:
    path = config.HOME / "privacy.bin"
    if not path.exists():
        return {"global": {}, "projects": {}}
    blob = path.read_bytes()
    if blob.startswith(b"{"):
        blob = base64.b64decode(json.loads(blob)["encrypted"], validate=True)
    return json.loads(crypto.decrypt(blob))


def _pattern(value: str):
    """Limit custom patterns to flat expressions to avoid nested backtracking."""
    try:
        from re import _parser, _constants
    except ImportError:
        import sre_parse as _parser
        import sre_constants as _constants
    variable_repeats = 0

    def check(items, repeated=False):
        nonlocal variable_repeats
        for op, arg in items:
            if op in (_constants.MAX_REPEAT, _constants.MIN_REPEAT):
                low, high, child = arg
                if repeated or high == _constants.MAXREPEAT or high > 1024:
                    raise ValueError("规则不支持嵌套或过大的重复")
                if low != high:
                    variable_repeats += 1
                    if variable_repeats > 1 or high > 128:
                        raise ValueError("规则最多使用一个可变重复，范围上限为 128")
                check(child, True)
            elif op == _constants.SUBPATTERN:
                check(arg[-1], repeated)
            elif op == _constants.BRANCH:
                if repeated:
                    raise ValueError("重复分组中不能包含分支")
                for branch in arg[1]:
                    check(branch)
            elif op not in (_constants.LITERAL, _constants.NOT_LITERAL, _constants.IN,
                            _constants.ANY, _constants.AT, _constants.CATEGORY):
                raise ValueError("规则不支持引用、断言或特殊分组")
    check(_parser.parse(value, 0))
    if re.compile(value).search(""):
        raise ValueError("规则不能匹配空文本")


def validate(value: dict) -> dict:
    if not isinstance(value, dict) or value.get("level", "highest") not in LEVELS:
        raise ValueError("无效保护等级")
    level = value.get("level", "highest")
    types = value.get("types")
    if types is None:
        types = list(TYPES) if level == "highest" else []
    if not isinstance(types, list) or any(t not in TYPES for t in types):
        raise ValueError("无效信息类型")
    failure = value.get("failure", os.environ.get("CLOAKROOM_FAILURE_POLICY", "send"))
    if failure not in ("send", "hide"):
        raise ValueError("无效失败策略")
    output = {"level": level, "types": sorted(set(types)), "failure": failure}
    for name in ("keywords", "patterns"):
        items = value.get(name, [])
        if not isinstance(items, list) or len(items) > 128:
            raise ValueError("每类自定义规则最多 128 条")
        if any(not isinstance(s, str) or not s.strip() or len(s) > 1024 for s in items):
            raise ValueError("自定义规则必须是 1 至 1024 字符的文本")
        output[name] = list(dict.fromkeys(items))
    try:
        for pattern in output["patterns"]:
            _pattern(pattern)
    except re.error as e:
        raise ValueError("正则表达式无效") from e
    return output


def settings(project: str | None = None, *, edit=False) -> dict:
    key = project_key(current_project() if project is None else project)
    data = _load()
    selected = ""
    for candidate in sorted(data["projects"], key=len, reverse=True):
        if key == candidate or key.startswith(candidate + os.sep):
            selected = candidate
            break
    policy = validate(data["projects"][selected] if selected else data["global"])
    result = {**policy, "label": LEVELS[policy["level"]], "project": key, "source": selected,
              "core": sorted(CORE), "custom_count": len(policy["keywords"]) + len(policy["patterns"]),
              "levels": LEVELS, "available_types": list(TYPES)}
    if not edit:
        result.pop("keywords")
        result.pop("patterns")
    return result


def save(value: dict, project: str = "", *, inherit=False) -> dict:
    key = project_key(project)
    policy = validate(value)
    directory = config.private_dir()
    with store.locked(directory / "privacy.lock", seconds=5):
        data = _load()
        if key:
            if inherit:
                data["projects"].pop(key, None)
            else:
                data["projects"][key] = policy
        else:
            data["global"] = policy
        # The worker's parent can honor the failure choice even when Python cannot start.
        failures = {hashlib.sha256(p.encode()).hexdigest(): v.get("failure", "send")
                    for p, v in data["projects"].items()}
        failures["global"] = data["global"].get("failure", "send")
        envelope = {"failurePolicies": failures,
                    "encrypted": base64.b64encode(crypto.encrypt(json.dumps(data).encode("utf-8"))).decode()}
        store.write_atomic(directory / "privacy.bin", json.dumps(envelope).encode())
    return settings(key, edit=True)


def apply(cfg: dict) -> dict:
    policy = settings(edit=True)
    cfg["privacy"] = {k: v for k, v in policy.items() if k not in ("keywords", "patterns")}
    cfg["protections"] = {**cfg.get("protections", {}), "enabled": True, "secret": True,
                          "file": True, "command": True, "mcp": True,
                          "pii": bool(policy["types"]), "privacy_level": policy["level"],
                          "privacy_types": policy["types"]}
    cfg["always"] = list(cfg["always"]) + [(s, "CUSTOM") for s in policy["keywords"]]
    cfg["always"] += [("re:" + s, "CUSTOM") for s in policy["patterns"]]
    if policy["level"] != "highest":
        needs_model = bool(set(policy["types"]) & {"PERSON", "ADDRESS", "DATE", "URL"})
        if not needs_model:
            cfg["mode"] = "rules"
        cfg.update(egress="off", codex_hold_long_running=False, strict_detection=False)
    return cfg


_IP = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])")
_IPV6 = re.compile(r"(?<![\w:])(?:[A-Fa-f0-9]{0,4}:){2,7}[A-Fa-f0-9]{0,4}(?![\w:])")
_HOST = re.compile(r"(?i)\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|cn|io|dev|app|edu|gov|cloud|internal|local|co\.uk)\b")
_PATH = re.compile(r"(?<![\w])(?:[A-Za-z]:[\\/](?![\\/])|~[\\/]|/(?:home|Users|etc|srv|var)/)[^\s\"'<>|]+")
_AUTH = re.compile(r"(?i)\b(?:Bearer|Basic)\s+([A-Za-z0-9_+/.=-]{8,})")
_COOKIE = re.compile(r"(?im)\b(?:set-cookie|cookie)\s*[:=]\s*[\"']?([^\r\n\"']+)")
_COOKIE_VALUE = re.compile(r"(?:^|;\s*)[^=;\s]+=([^;\s]+)")


def extra_findings(text: str, types) -> list[rules.Finding]:
    output = []
    for match in _AUTH.finditer(text):
        if not match.group(1).startswith("PII_"):
            output.append(rules.Finding(*match.span(1), "SECRET", "authorization", keyed=True))
    for line in _COOKIE.finditer(text):
        for value in _COOKIE_VALUE.finditer(line.group(1)):
            name = value.group(0).partition("=")[0].strip(" ;").lower()
            if name == "theme" and value.group(1) in ("light", "dark", "auto", "system"):
                continue
            if value.group(1).startswith(("${", "$", "PII_")):
                continue
            start = line.start(1) + value.start(1)
            output.append(rules.Finding(start, start + len(value.group(1)), "SECRET", "cookie", keyed=True))
    for kind, pattern in (("IP", _IP), ("IP", _IPV6), ("DOMAIN", _HOST), ("PATH", _PATH)):
        if kind not in types:
            continue
        for match in pattern.finditer(text):
            if kind == "DOMAIN" and match.start() and text[match.start() - 1] == "@":
                continue
            if kind == "DOMAIN" and safe.RESERVED_DOMAINS.search("@" + match.group()):
                continue
            if kind == "IP":
                try:
                    ipaddress.ip_address(match.group())
                except ValueError:
                    continue
            output.append(rules.Finding(*match.span(), kind, "privacy-type", keyed=True))
    return output
