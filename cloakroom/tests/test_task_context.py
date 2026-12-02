"""Synthetic workflows that preserve task intent after privacy rewriting."""
import secrets

from cloakroom import bridge, config, privacy
from cloakroom.vault import Vault


def _mask(text, session):
    result = bridge.mask_messages(
        [{"role": "user", "content": [{"type": "text", "text": text}]}],
        session,
    )
    assert not result["degraded"]
    return result["messages"][0]["content"][0]["text"]


def test_log_summary_keeps_diagnostic_context():
    privacy.save({"level": "medium", "types": ["EMAIL"]})
    email = "owner@synthetic.example"
    text = (
        "Summarize the incident and list the next action.\n"
        f"ERROR {email} request timed out after 30s\n"
        "Next action: retry the worker once."
    )

    output = _mask(text, "workflow-log")

    assert email not in output
    assert "Summarize the incident and list the next action." in output
    assert "request timed out after 30s" in output
    assert "Next action: retry the worker once." in output


def test_config_rewrite_keeps_environment_reference():
    privacy.save({"level": "lowest"})
    field = "API" + "_KEY"
    value = secrets.token_hex(24)
    text = (
        "Replace the embedded deployment credential with an environment lookup.\n"
        f"{field}={value}\n"
        'replacement = os.environ["SERVICE_API_KEY"]\n'
    )

    output = _mask(text, "workflow-config")

    assert value not in output
    assert "Replace the embedded deployment credential" in output
    assert field + "=PII_" in output
    assert 'os.environ["SERVICE_API_KEY"]' in output


def test_repeated_contact_value_gets_one_restorable_placeholder():
    privacy.save({"level": "medium", "types": ["EMAIL"]})
    email = "repeat-contact@synthetic.example"
    text = f"Deduplicate these contacts: {email}; notify {email} when complete."
    session = "workflow-duplicates"

    output = _mask(text, session)
    placeholders = Vault(config.vault_path(session)).by_placeholder
    assert len(placeholders) == 1
    placeholder, value = next(iter(placeholders.items()))
    assert value == email
    assert output == f"Deduplicate these contacts: {placeholder}; notify {placeholder} when complete."
