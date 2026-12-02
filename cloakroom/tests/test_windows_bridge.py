"""Regressions for automatic input rewriting and Windows fail-closed storage."""
import json
import subprocess
import sys


def test_prompt_is_rewritten_and_restorable():
    from cloakroom import bridge
    from cloakroom.vault import Vault
    from cloakroom import config
    value = "owner@synthetic.example"
    secret = "sk-proj-" + "syntheticcredential" * 3 # pragma: allowlist secret
    messages = [{"role": "user", "id": "one", "content": [
        {"type": "text", "text": f"Please use {value}. API_KEY={secret}",
         "text_elements": [[{"start": 0, "end": 12}]]}]}] # pragma: allowlist secret
    result = bridge.mask_messages(messages, "bridge-session")
    wire = json.dumps(result)
    assert value not in wire and secret not in wire
    assert result["count"] >= 2
    assert result["messages"][0]["id"] == "one"
    masked = result["messages"][0]["content"][0]["text"]
    assert result["messages"][0]["content"][0]["text_elements"] == []
    restored, unknown = Vault(config.vault_path("bridge-session")).restore(masked)
    assert value in restored and secret in restored and not unknown


def test_rules_mode_runs_one_scan(monkeypatch):
    from cloakroom import bridge, privacy
    privacy.save({"level": "lowest"})
    scans = []
    scan = bridge.engine.mask
    monkeypatch.setattr(bridge.engine, "mask", lambda *a, **k: (scans.append(None), scan(*a, **k))[1])
    text = "ordinary synthetic text with no identifiers"
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "text", "text": text}]}], "single-scan")
    assert len(scans) == 1
    assert not result["degraded"] and text in json.dumps(result)


def test_unchanged_text_keeps_text_elements():
    from cloakroom import bridge, privacy
    privacy.save({"level": "lowest"})
    part = {"type": "text", "text": "ordinary text",
            "text_elements": [[{"start": 0, "end": 8}]], "custom": "kept"}
    result = bridge.mask_messages([{"role": "user", "content": [part]}], "text-elements")
    assert result["messages"][0]["content"][0] == part


def test_rules_mode_passes_original_image_without_ocr(monkeypatch):
    from cloakroom import bridge, privacy
    privacy.save({"level": "lowest", "types": ["ACCOUNT"]})
    image = {"type": "image", "url": "synthetic-image"}
    result = bridge.mask_messages([{"role": "user", "content": [image]}], "original-image")
    assert result["messages"][0]["content"] == [image]
    assert not result["degraded"]


def test_image_is_preserved_while_neighboring_text_is_masked(monkeypatch):
    from cloakroom import bridge, privacy
    privacy.save({"level": "medium", "types": ["EMAIL"]})
    image = {"type": "localImage", "path": r"C:\synthetic\original.png"}
    monkeypatch.setattr(bridge, "_attachment",
                        lambda _: (_ for _ in ()).throw(AssertionError("images should bypass OCR")))
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "text", "text": "Contact owner@synthetic.example"},
        image,
    ]}], "original-image")
    content = result["messages"][0]["content"]
    assert content[1] == image
    assert "owner@synthetic.example" not in json.dumps(content)
    assert result["count"] == 1


def test_failure_event_has_safe_stage_reason_and_timing(monkeypatch):
    from cloakroom import bridge, privacy
    privacy.save({"level": "highest", "failure": "send"})
    monkeypatch.delenv("CLOAKROOM_MODE", raising=False)
    monkeypatch.setattr(bridge.client, "mask",
                        lambda *a, **k: (_ for _ in ()).throw(RuntimeError("failure-detail-marker")))
    record = {}
    monkeypatch.setattr(bridge.events, "record", lambda *a, **k: record.update(args=a, kwargs=k))
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "text", "text": "private input marker"}]}], "safe-diagnostics")
    event = record["kwargs"]["extra"]["failures"][0]
    assert result["degraded"]
    assert record["args"][4] > 0 and event["ms"] > 0
    assert {key: event[key] for key in ("stage", "reason", "count")} == {
        "stage": "recognition", "reason": "internal-error", "count": 1}
    logged = json.dumps(record)
    assert "private input marker" not in logged and "failure-detail-marker" not in logged


def test_worker_returns_masked_json_and_never_echoes_bad_input():
    from cloakroom import config
    request = {"id": 1, "method": "mask", "session": "stdio", "messages": [
        {"role": "user", "content": [{"type": "text", "text": "mail=worker@synthetic.example"}]}]}
    project = str(config.HOME / "worker-project")
    save = {"id": 2, "method": "savePrivacy", "project": project, "policy": {"level": "lowest"}}
    inherit = {"id": 3, "method": "savePrivacy", "project": project, "inherit": True}
    process = subprocess.run([sys.executable, "-m", "cloakroom.bridge"],
                             input="\n".join(json.dumps(item) for item in (request, save, inherit)) + "\ninvalid PRIVATE_INPUT\n",
                             capture_output=True, text=True, timeout=20)
    assert process.returncode == 0
    assert "worker@synthetic.example" not in process.stdout
    assert "PRIVATE_INPUT" not in process.stdout + process.stderr
    replies = [json.loads(line) for line in process.stdout.splitlines()]
    assert replies[0]["result"]["count"] >= 1
    assert replies[1]["result"]["level"] == "lowest"
    assert replies[2]["result"]["level"] == "highest"
    assert replies[3]["error"] == "invalid-request"


def test_failure_replaces_content_and_continues(monkeypatch):
    from cloakroom import privacy
    privacy.save({"level": "highest", "failure": "hide"})
    monkeypatch.delenv("CLOAKROOM_MODE", raising=False)
    from cloakroom import bridge
    monkeypatch.setattr(bridge.client, "mask", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("RAW_SECRET")))
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "text", "text": "unclassified private data"}]}], "failure")
    assert result["degraded"]
    assert "unclassified private data" not in json.dumps(result)
    assert "RAW_SECRET" not in json.dumps(result)
    assert result["messages"]
    assert result["messages"][0]["content"][0]["text_elements"] == []


def test_chinese_sensitive_labels_are_masked():
    from cloakroom import bridge
    text = "姓名：测试张三\n手机号：13800138000\n家庭住址：测试省测试市虚构路12号\n密码：虚构口令123456" # pragma: allowlist secret
    result = bridge.mask_messages([{"role": "user", "content": [{"type": "text", "text": text}]}], "cn")
    wire = json.dumps(result, ensure_ascii=False)
    for value in ("测试张三", "13800138000", "虚构路12号", "虚构口令123456"): # pragma: allowlist secret
        assert value not in wire


def test_media_replaced_when_it_cannot_be_checked():
    from cloakroom import privacy
    privacy.save({"failure": "hide"})
    from cloakroom import bridge
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "image", "url": "data:image/png;base64,not-an-image"},
        {"type": "audio", "data": "PRIVATE_BYTES"}]}], "media")
    wire = json.dumps(result)
    assert "PRIVATE_BYTES" not in wire
    assert [part["type"] for part in result["messages"][0]["content"]] == ["image", "text"]


def test_placeholder_shaped_source_is_not_assigned_to_new_value():
    from cloakroom import bridge, config
    from cloakroom.vault import Vault
    session = "collision"
    vault = Vault(config.vault_path(session))
    vault._save()
    fake = vault._sign("PII_EMAIL_1")
    result = bridge.mask_messages([{"role": "user", "content": [
        {"type": "text", "text": fake + " new@synthetic.example"}]}], session)
    text = result["messages"][0]["content"][0]["text"]
    new = Vault(config.vault_path(session))
    assert new.lookup(fake) is None
    assert "PII_EMAIL_2_" in text


def test_fragment_sanitizing_keeps_no_suffix_and_preserves_other_fields():
    from cloakroom import config, hook
    from cloakroom.vault import Vault
    value = "fixture0123456789abcdef0123456789"
    Vault(config.vault_path("fragment")).placeholder(value, "SECRET")
    fragment = value[7:23]
    output, hits = hook._encoded_check(
        {"stdout": "prefix " + fragment, "stderr": "ordinary diagnostic"},
        {"tool_input": {"command": "cut"}}, "fragment", [],
    )
    assert hits
    assert fragment[-6:] not in output["stdout"]
    assert output["stderr"] == "ordinary diagnostic"
    assert output["stdout"].startswith("prefix ")


def test_fragment_ranges_cover_overlap_repeats_and_whitespace():
    from cloakroom import config, hook
    from cloakroom.vault import Vault
    value = "fixture0123456789abcdef0123456789"
    Vault(config.vault_path("ranges")).placeholder(value, "SECRET")
    for length in range(10, len(value) + 1):
        fragment = value[:length]
        for visible in (fragment, " \n".join(fragment)):
            text = "begin | " + visible + " | middle | " + visible + " | end"
            output, hits = hook._encoded_check(text, {}, "ranges", [])
            assert hits and output == ("begin | [Cloakroom masked sensitive fragment] | middle | "
                                       "[Cloakroom masked sensitive fragment] | end")


def test_base64_masking_preserves_surrounding_text_and_all_runs():
    import base64
    from cloakroom import hook
    values = ["DB_PASSWORD=fixtureAbc9876", "API_KEY=fixtureDef54321"] # pragma: allowlist secret
    blobs = [base64.b64encode(value.encode()).decode() for value in values]
    text = "begin | " + blobs[0] + " | middle | " + blobs[1] + " | end"
    output, hits = hook._encoded_check(text, {}, "base64-ranges", [])
    assert hits and output.startswith("begin | ") and output.endswith(" | end")
    assert " | middle | " in output and output.count("PII_SECRET_") == 2
    assert not any(value in output or blob in output for value, blob in zip(values, blobs))


def test_detection_switches_include_model_password_kind(monkeypatch):
    from cloakroom import engine, rules
    text = "alphaBravo alphaCharlie owner@quillmere.net"
    findings = [rules.Finding(0, 10, "SECRET", "fixture"),
                rules.Finding(11, 23, "PASSWORD", "fixture"),
                rules.Finding(24, len(text), "EMAIL", "fixture")]
    monkeypatch.setattr(rules, "scan", lambda _: findings)
    pii, _ = engine.detect(text, "rules", strict=True, protections={"secret": False}) # pragma: allowlist secret
    secrets, _ = engine.detect(text, "rules", strict=True, protections={"pii": False}) # pragma: allowlist secret
    assert {f.kind for f in pii} == {"EMAIL"}
    assert {f.kind for f in secrets} == {"SECRET", "PASSWORD"}


def test_model_recheck_ignores_placeholders_and_still_finds_adjacent_raw_values(monkeypatch):
    from cloakroom import engine, rules
    placeholders = "Contact PII_EMAIL_1_abcdef API_KEY=PII_SECRET_1_abcdef"
    raw = "remainingRawValue"
    text = placeholders + " additional " + raw

    def model_findings(model_text):
        assert "PII_" not in model_text and len(model_text) == len(text)
        start = model_text.index(raw)
        return [rules.Finding(start, start + len(raw), "SECRET", "model:secret")]

    monkeypatch.setattr(engine, "model_findings", model_findings)
    findings, _ = engine.detect(text, "full")
    assert [f.value(text) for f in findings] == [raw]


def test_service_upgrade_stop_requires_matching_token(monkeypatch):
    import threading
    import urllib.error
    import urllib.request
    from http.server import ThreadingHTTPServer
    import pytest
    from cloakroom import client, daemon

    server = ThreadingHTTPServer(("127.0.0.1", 0), daemon.Handler)

    def run():
        with server:
            server.serve_forever(poll_interval=0.05)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    port = server.server_address[1]
    monkeypatch.setenv("CLOAKROOM_PORT", str(port))
    try:
        request = urllib.request.Request(f"http://127.0.0.1:{port}/shutdown", b"{}",
                                         {"X-Cloakroom-Token": "wrong-home-token"}) # pragma: allowlist secret
        with pytest.raises(urllib.error.HTTPError) as failure:
            urllib.request.urlopen(request, timeout=2)
        assert failure.value.code == 403 and client.health(port)
        assert client.stop_background()
        thread.join(timeout=2)
        assert not thread.is_alive()
        assert client.stop_background() is False
    finally:
        server.shutdown()
        server.server_close()
