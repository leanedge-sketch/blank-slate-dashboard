from datetime import datetime, timedelta, timezone

from app.services.password_change_service import (
    _reset_delivery_message,
    _token_email,
    active_pending_resets,
    create_password_reset_token,
    remove_pending_reset,
    upsert_pending_reset,
)


def _record(email: str, *, hours: int = 24, reason: str = "forgot_password") -> dict:
    now = datetime.now(timezone.utc)
    return {
        "id": email.split("@")[0],
        "email": email,
        "name": "Test",
        "reason": reason,
        "requested_at": now.isoformat(),
        "expires_at": (now + timedelta(hours=hours)).isoformat(),
    }


def test_expired_requests_are_hidden():
    items = [
        _record("old@leanchem.com", hours=-1),
        _record("new@leanchem.com", hours=2),
        {"email": "bad@leanchem.com"},
        "not-a-request",
    ]
    active = active_pending_resets(items)
    assert [item["email"] for item in active] == ["new@leanchem.com"]


def test_newer_request_replaces_the_same_email():
    first = _record("person@leanchem.com", reason="forgot_password")
    second = _record("person@leanchem.com", reason="change_password")
    other = _record("other@leanchem.com")
    merged = upsert_pending_reset([first, other], second)
    assert [item["email"] for item in merged] == [
        "other@leanchem.com",
        "person@leanchem.com",
    ]
    assert merged[-1]["reason"] == "change_password"


def test_remove_pending_reset_by_email():
    items = [_record("a@leanchem.com"), _record("b@leanchem.com")]
    remaining = remove_pending_reset(items, email="A@leanchem.com")
    assert [item["email"] for item in remaining] == ["b@leanchem.com"]


def test_token_email_round_trip():
    token = create_password_reset_token(email="Person@LeanChem.com", display_name="Person")
    assert _token_email(token) == "person@leanchem.com"


def test_delivery_message_prefers_the_employees_page_when_email_fails():
    message = _reset_delivery_message(
        target_email="person@leanchem.com",
        admin_email="katysolomon95@gmail.com",
        stored=True,
        email_sent=False,
        telegram_sent=False,
        requester_email_sent=True,
    )
    assert "Employees page" in message
    assert "could not be sent" in message
    assert "confirmation was emailed to person@leanchem.com" in message
