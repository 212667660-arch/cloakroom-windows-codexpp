"""Protection levels must change scope without weakening credential detection."""
import concurrent.futures
import json
import secrets

import pytest

from cloakroom import bridge, client, config, engine, privacy, rules


def test_defaults_and_core_detection_at_every_level():
    assert config.load()["privacy"]["level"] == "highest"
    value = secrets.token_urlsafe(24)
    for level in privacy.LEVELS:
        privacy.save({"level": level})
        cfg = config.load()
        cfg["protections"]["secret"] = False
        for text in (f"API_KEY={value}", f"password='{value}'", f"Cookie: session={value}; theme=dark",
                     f"Authorization: Bearer {value}", f"refresh_token={value}"):
            result = engine.mask(text, mode="rules", protections=cfg["protections"], allow=[value])
            assert value not in result.text
            assert result.masked


def test_lowest_preserves_ordinary_work_and_version():
    privacy.save({"level": "lowest"})
    text = ('版本已经更新为2.8.0了\nHost deploy-alias\nHostName 10.20.30.40\n'
            'IdentityFile ~/.ssh/id_ed25519\nssh-agent\nAPI_KEY=${SERVICE_API_KEY}\n'
            'token = os.environ.get("TOKEN")\npassword = config.read_password()\n'
            'ssh deploy-alias\nhttps://service.internal/path\n公开类型 SECRET PASSWORD\n')
    result = bridge.mask_messages([{"role": "user", "content": [{"type": "text", "text": text}]}], "ordinary")
    assert result["messages"][0]["content"][0]["text"] == text
    assert not result["degraded"] and not result["count"]


def test_project_rules_encrypted_isolated_and_inherited(tmp_path):
    project_a, project_b = str(tmp_path / "a"), str(tmp_path / "b")
    privacy.save({"level": "lowest"})
    privacy.save({"level": "medium", "types": ["EMAIL"], "keywords": ["内部项目甲"],
                  "patterns": [r"CASE-[0-9]{6}"]}, project_a)
    text = "mail=someone@quillmere.net 内部项目甲 CASE-683952"

    def check(project):
        with privacy.scope(project):
            cfg = config.load()
            return engine.mask(text, mode=cfg["mode"], always=cfg["always"], protections=cfg["protections"]).text
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        masked, plain = list(pool.map(check, [project_a, project_b]))
    assert "someone@quillmere.net" not in masked and "内部项目甲" not in masked and "CASE-683952" not in masked
    assert plain == text
    assert privacy.settings(str(tmp_path / "a" / "child"))["source"] == privacy.project_key(project_a)
    assert "内部项目甲".encode() not in (config.HOME / "privacy.bin").read_bytes()
    assert "keywords" not in privacy.settings(project_a)
    privacy.save({}, project_a, inherit=True)
    assert privacy.settings(project_a)["level"] == "lowest"


@pytest.mark.parametrize("pattern", ["(", "(a+)+", "(a|aa)+", "a*a*", "(?=secret)", "a*", r"(ab)\1"])
def test_rejects_invalid_or_costly_custom_patterns(pattern):
    with pytest.raises(ValueError):
        privacy.save({"patterns": [pattern]})


def test_failure_continues_after_core_preflight(monkeypatch):
    privacy.save({"level": "highest", "failure": "send"})
    monkeypatch.delenv("CLOAKROOM_MODE", raising=False)
    value = secrets.token_hex(20)
    text = f"版本已经更新为2.8.0了 API_KEY={value}"
    monkeypatch.setattr(client, "mask", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("private detail")))
    result = bridge.mask_messages([{"role": "user", "content": [{"type": "text", "text": text}]}], "fail-send")
    wire = json.dumps(result, ensure_ascii=False)
    assert result["degraded"] and "2.8.0" in wire and "可能未脱敏" in wire
    assert value not in wire and "private detail" not in wire
    privacy.save({"level": "highest", "failure": "hide"})
    result = bridge.mask_messages([{"role": "user", "content": [{"type": "text", "text": text}]}], "fail-hide")
    assert "2.8.0" not in json.dumps(result)


def test_model_deadline_keeps_completed_local_check(monkeypatch):
    privacy.save({"level": "highest", "failure": "send"})
    monkeypatch.delenv("CLOAKROOM_MODE", raising=False)
    value = secrets.token_hex(20)

    def slow_model(*args, **kwargs):
        assert 0 < client.seconds_left() <= 2.0
        raise TimeoutError()

    monkeypatch.setattr(client, "mask", slow_model)
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "text", "text": f"版本2.8.0 API_KEY={value}"}]}], "deadline")
    wire = json.dumps(result, ensure_ascii=False)
    assert result["degraded"] and "2.8.0" in wire and "可能未脱敏" in wire
    assert value not in wire
    assert client.seconds_left() == client.REQUEST_SECONDS


def test_public_labels_and_expressions_do_not_become_secrets(monkeypatch):
    text = 'SECRET token = json.loads(raw) password = config.read_password() secretMasked: !wire.includes(value)'
    monkeypatch.setattr(engine, "model_findings", lambda s: [rules.Finding(0, 6, "SECRET", "model:secret")])
    found, _ = engine.detect(text, "full")
    assert not found


def test_theme_cookie_value_stays_public():
    privacy.save({"level": "lowest"})
    cfg = config.load()
    value = secrets.token_hex(20)
    result = engine.mask(f"Cookie: session={value}; theme=dark", mode="rules", protections=cfg["protections"])
    assert value not in result.text and "theme=dark" in result.text


def test_lowest_also_applies_to_encoded_tool_output():
    from cloakroom import hook
    from cloakroom.vault import Vault
    privacy.save({"level": "lowest"})
    vault = Vault(config.vault_path("levels-output"))
    vault.placeholder("559182763084", "ACCOUNT")
    text = "normal account 559182763084"
    output, hits = hook._encoded_check(text, {"tool_input": {"command": "read"}}, "levels-output", [])
    assert output == text and not hits


def test_highest_hides_server_details_but_preserves_version():
    privacy.save({"level": "highest"})
    text = "版本2.8.0 HostName 10.20.30.40 server.internal IdentityFile C:\\private\\id_ed25519 ~/.ssh/id_ed25519"
    result = bridge.mask_messages([{"role": "user", "content": [{"type": "text", "text": text}]}], "highest-server")
    wire = json.dumps(result, ensure_ascii=False)
    assert "2.8.0" in wire
    assert "10.20.30.40" not in wire and "server.internal" not in wire and "private" not in wire
    assert "~/.ssh/id_ed25519" not in wire


def test_new_session_uses_project_before_session_query_catches_up(tmp_path):
    project = str(tmp_path / "pending-project")
    privacy.save({"level": "lowest"})
    privacy.save({"level": "medium", "types": ["EMAIL"]}, project)
    privacy.note_session("pending", project)
    result = bridge.mask_messages([{"role": "user", "content": [{"type": "text", "text": "mail=pending@quillmere.net"}]}], "pending")
    assert result["privacy"]["source"] == privacy.project_key(project)
    assert "pending@quillmere.net" not in json.dumps(result)
