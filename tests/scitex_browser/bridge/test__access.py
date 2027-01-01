"""Job identity is bound to relay data."""

import hashlib
import json
import time

from scitex_browser.bridge._access import agent_access, verified_job


def test_job_uses_registered_name_and_task(tmp_path):
    # Arrange
    proof = {"id": "receipt-job", "token": "s" * 40, "agent": "other"}
    until = int(time.time() * 1000) + 60000
    entry = {
        "sha256": hashlib.sha256(proof["token"].encode()).hexdigest(),
        "agent": "receipt-worker",
        "task": "Save receipts",
        "until": until,
    }
    (tmp_path / "job-credentials.json").write_text(json.dumps({proof["id"]: entry}))

    # Act
    identity = verified_job(tmp_path, proof)

    # Assert
    assert identity == {
        "id": proof["id"],
        "agent": "receipt-worker",
        "task": "Save receipts",
        "until": until,
    }


def test_unregistered_job_cannot_claim_a_name(tmp_path):
    # Arrange
    proof = {"id": "receipt-job", "token": "s" * 40, "agent": "other"}

    # Act
    identity = verified_job(tmp_path, proof)

    # Assert
    assert identity is None


def test_guest_proof_cannot_be_used_with_another_label(tmp_path):
    # Arrange
    proof = {"id": "test-job", "token": "s" * 40}
    entry = {
        "sha256": hashlib.sha256(proof["token"].encode()).hexdigest(),
        "agent": "receipt-worker",
        "task": "Save receipts",
        "until": int(time.time() * 1000) + 60000,
    }
    (tmp_path / "job-credentials.json").write_text(json.dumps({proof["id"]: entry}))

    # Act
    access = agent_access(tmp_path, "ask-browser", "other-worker", proof)

    # Assert
    assert access == (False, None)


def test_configured_finance_can_use_regular_bridge_access(tmp_path):
    # Arrange
    (tmp_path / "legacy-agents.json").write_text(json.dumps(["finance"]))

    # Act
    access = agent_access(tmp_path, "snapshot", "finance", None)

    # Assert
    assert access == (True, None)
