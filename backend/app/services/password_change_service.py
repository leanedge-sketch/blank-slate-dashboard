"""
Password change and admin-assisted password reset service.
When a user forgets their password or wants to change it, a reset link is emailed
to the administrator (katysolomon95@gmail.com) so a new password can be assigned.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html as html_lib
import json
import secrets
from datetime import datetime, timedelta, timezone

from supabase import Client

from app.config import settings
from app.services.email_service import EmailNotConfiguredError, send_email

CODE_TTL_MINUTES = 15
RESET_TOKEN_TTL_HOURS = 24
DEFAULT_ADMIN_RESET_EMAIL = "katysolomon95@gmail.com"
DEFAULT_FRONTEND_BASE_URL = "https://blank-slate-dashboard-plum.vercel.app"
META_CODE_HASH = "password_change_code_hash"
META_EXPIRES = "password_change_expires"
META_NEW_PASSWORD_HASH = "password_change_new_password_hash"
META_LAST_RESET_NONCE = "last_reset_nonce"
META_PENDING_ADMIN_RESET_TOKEN = "pending_admin_reset_token"
META_PENDING_RESETS = "pending_password_resets"
MAX_PENDING_RESETS = 25


def _admin_reset_email() -> str:
    configured = (getattr(settings, "PASSWORD_RESET_ADMIN_EMAIL", "") or "").strip()
    return configured or DEFAULT_ADMIN_RESET_EMAIL


def _user_id(user: object) -> str:
    if isinstance(user, dict):
        uid = user.get("id")
    else:
        uid = getattr(user, "id", None)
    if not uid:
        raise ValueError("User id not found")
    return str(uid)


def _user_email(user: object) -> str:
    if isinstance(user, dict):
        email = user.get("email")
    else:
        email = getattr(user, "email", None)
    if not email:
        raise ValueError("User email not found")
    return str(email).lower().strip()


def _user_metadata(user: object) -> dict:
    if isinstance(user, dict):
        meta = user.get("user_metadata") or {}
    else:
        meta = getattr(user, "user_metadata", None) or {}
    return dict(meta) if meta else {}


def _pepper() -> str:
    return settings.JWT_SECRET or settings.SUPABASE_SERVICE_KEY or "leanchem"


def _hash_code(code: str) -> str:
    return hashlib.sha256(f"{_pepper()}:{code}".encode()).hexdigest()


def _hash_new_password(password: str) -> str:
    return hashlib.sha256(f"{_pepper()}:new:{password}".encode()).hexdigest()


def _generate_code() -> str:
    return f"{secrets.randbelow(900000) + 100000:06d}"


def create_password_reset_token(
    *,
    email: str,
    display_name: str | None = None,
    reason: str = "forgot_password",
    ttl_hours: int = RESET_TOKEN_TTL_HOURS,
) -> str:
    """Create an HMAC-signed token allowing the administrator to assign a new password."""
    normalized_email = str(email or "").lower().strip()
    if not normalized_email:
        raise ValueError("Email address is required")
    now = datetime.now(timezone.utc)
    payload = {
        "email": normalized_email,
        "name": (display_name or "").strip(),
        "reason": reason,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=ttl_hours)).timestamp()),
        "nonce": secrets.token_hex(8),
    }
    raw_json = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(raw_json).decode("ascii").rstrip("=")
    sig = hmac.new(
        _pepper().encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return f"{payload_b64}.{sig}"


def verify_password_reset_token(token: str) -> dict:
    """Verify signature and expiration of a password reset token and return its payload."""
    cleaned = (token or "").strip()
    if not cleaned or "." not in cleaned:
        raise ValueError("Invalid password reset link.")
    payload_b64, sig = cleaned.rsplit(".", 1)
    expected_sig = hmac.new(
        _pepper().encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        raise ValueError("Invalid password reset link.")

    padding = "=" * (-len(payload_b64) % 4)
    try:
        raw_json = base64.urlsafe_b64decode((payload_b64 + padding).encode("ascii"))
        payload = json.loads(raw_json.decode("utf-8"))
    except Exception as exc:
        raise ValueError("Invalid password reset link.") from exc

    if not isinstance(payload, dict) or not payload.get("email"):
        raise ValueError("Invalid password reset link.")

    exp = int(payload.get("exp") or 0)
    if int(datetime.now(timezone.utc).timestamp()) > exp:
        raise ValueError("This reset link has expired. Please request a new reset link.")

    return payload


def _extract_users_list(response: object) -> list:
    if isinstance(response, list):
        return response
    users = getattr(response, "users", None)
    if isinstance(users, list):
        return users
    data = getattr(response, "data", None)
    if isinstance(data, list):
        return data
    if isinstance(data, dict) and isinstance(data.get("users"), list):
        return data["users"]
    return []


def _find_auth_user_by_email(supabase: Client, email: str) -> object | None:
    target = str(email or "").lower().strip()
    if not target:
        return None
    page = 1
    per_page = 1000
    while page <= 10:
        try:
            res = supabase.auth.admin.list_users(page=page, per_page=per_page)
        except TypeError:
            res = supabase.auth.admin.list_users()
        users = _extract_users_list(res)
        for u in users:
            u_email = u.get("email") if isinstance(u, dict) else getattr(u, "email", None)
            if u_email and str(u_email).lower().strip() == target:
                return u
        if len(users) < per_page:
            break
        page += 1
    return None


def _esc(value: object) -> str:
    return html_lib.escape(str(value or ""), quote=True)


def _parse_expiry(value: object) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _token_email(token: str) -> str | None:
    try:
        payload_b64 = str(token or "").rsplit(".", 1)[0]
        padding = "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(payload_b64 + padding))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    email = str(payload.get("email") or "").lower().strip()
    return email or None


def active_pending_resets(raw: object, *, now: datetime | None = None) -> list[dict]:
    """Return unexpired reset requests, oldest first."""
    if not isinstance(raw, list):
        return []
    moment = now or datetime.now(timezone.utc)
    active: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        email = str(item.get("email") or "").lower().strip()
        expires_at = _parse_expiry(item.get("expires_at"))
        if not email or expires_at is None or moment > expires_at:
            continue
        active.append({**item, "email": email})
    return active[-MAX_PENDING_RESETS:]


def upsert_pending_reset(items: list[dict], record: dict) -> list[dict]:
    """Keep one open request per email. A newer request replaces the older one."""
    email = str(record.get("email") or "").lower().strip()
    kept = [
        item
        for item in items
        if str(item.get("email") or "").lower().strip() != email
    ]
    kept.append({**record, "email": email})
    return kept[-MAX_PENDING_RESETS:]


def remove_pending_reset(
    items: list[dict],
    *,
    email: str | None = None,
    request_id: str | None = None,
) -> list[dict]:
    target = str(email or "").lower().strip()
    kept: list[dict] = []
    for item in items:
        if request_id and str(item.get("id") or "") == request_id:
            continue
        if target and str(item.get("email") or "").lower().strip() == target:
            continue
        kept.append(item)
    return kept


def _public_pending_reset(item: dict) -> dict:
    return {
        "id": item.get("id"),
        "email": item.get("email"),
        "name": item.get("name") or None,
        "reason": item.get("reason") or "forgot_password",
        "requested_at": item.get("requested_at"),
        "expires_at": item.get("expires_at"),
    }


def _ensure_admin_auth_user(supabase: Client) -> object | None:
    """Find the reset-inbox account, creating a confirmed user if it does not exist yet."""
    admin_email = _admin_reset_email()
    existing = _find_auth_user_by_email(supabase, admin_email)
    if existing is not None:
        return existing
    try:
        created = supabase.auth.admin.create_user(
            {
                "email": admin_email,
                "password": secrets.token_urlsafe(24),
                "email_confirm": True,
                "user_metadata": {"full_name": "Password reset inbox"},
            }
        )
    except Exception:
        return _find_auth_user_by_email(supabase, admin_email)
    user = getattr(created, "user", None)
    if user is not None:
        return user
    if isinstance(created, dict) and created.get("id"):
        return created
    return _find_auth_user_by_email(supabase, admin_email)


def _save_admin_reset_metadata(supabase: Client, mutator) -> bool:
    try:
        admin_user = _ensure_admin_auth_user(supabase)
        if admin_user is None:
            return False
        admin_uid = _user_id(admin_user)
        meta = _user_metadata(admin_user)
        try:
            response = supabase.auth.admin.get_user_by_id(admin_uid)
            fresh_user = getattr(response, "user", None)
            if fresh_user is not None:
                meta = _user_metadata(fresh_user)
        except Exception:
            pass
        mutator(meta)
        supabase.auth.admin.update_user_by_id(admin_uid, {"user_metadata": meta})
        return True
    except Exception:
        return False


def record_pending_password_reset(
    supabase: Client,
    *,
    email: str,
    display_name: str | None = None,
    reason: str = "forgot_password",
    token: str | None = None,
) -> bool:
    """Remember a reset request where an admin can assign the password in the app."""
    target_email = str(email or "").lower().strip()
    if not target_email:
        return False
    now = datetime.now(timezone.utc)
    record = {
        "id": secrets.token_hex(6),
        "email": target_email,
        "name": (display_name or "").strip(),
        "reason": reason or "forgot_password",
        "requested_at": now.isoformat(),
        "expires_at": (now + timedelta(hours=RESET_TOKEN_TTL_HOURS)).isoformat(),
    }

    def mutate(meta: dict) -> None:
        meta[META_PENDING_RESETS] = upsert_pending_reset(
            active_pending_resets(meta.get(META_PENDING_RESETS)),
            record,
        )
        if token:
            meta[META_PENDING_ADMIN_RESET_TOKEN] = token

    return _save_admin_reset_metadata(supabase, mutate)


def list_pending_password_resets(supabase: Client) -> list[dict]:
    admin_user = _find_auth_user_by_email(supabase, _admin_reset_email())
    if admin_user is None:
        return []
    items = active_pending_resets(_user_metadata(admin_user).get(META_PENDING_RESETS))
    return [_public_pending_reset(item) for item in items]


def dismiss_pending_password_reset(supabase: Client, *, email: str) -> bool:
    target_email = str(email or "").lower().strip()
    if not target_email:
        raise ValueError("Email address is required.")

    cleared = False

    def mutate(meta: dict) -> None:
        nonlocal cleared
        current = active_pending_resets(meta.get(META_PENDING_RESETS))
        remaining = remove_pending_reset(current, email=target_email)
        cleared = len(remaining) != len(current)
        meta[META_PENDING_RESETS] = remaining
        stored_token = meta.get(META_PENDING_ADMIN_RESET_TOKEN)
        if isinstance(stored_token, str) and _token_email(stored_token) == target_email:
            meta.pop(META_PENDING_ADMIN_RESET_TOKEN, None)

    if not _save_admin_reset_metadata(supabase, mutate):
        raise RuntimeError("Could not update the password reset list.")
    return cleared


def _clear_pending_reset_on_admin(
    supabase: Client,
    token: str | None = None,
    *,
    email: str | None = None,
) -> None:
    target_email = str(email or "").lower().strip()

    def mutate(meta: dict) -> None:
        if target_email:
            meta[META_PENDING_RESETS] = remove_pending_reset(
                active_pending_resets(meta.get(META_PENDING_RESETS)),
                email=target_email,
            )
        stored_token = meta.get(META_PENDING_ADMIN_RESET_TOKEN)
        if isinstance(stored_token, str) and (
            (token and stored_token == token)
            or (target_email and _token_email(stored_token) == target_email)
        ):
            meta.pop(META_PENDING_ADMIN_RESET_TOKEN, None)

    _save_admin_reset_metadata(supabase, mutate)


def _same_inbox(left: str, right: str) -> bool:
    return str(left or "").lower().strip() == str(right or "").lower().strip()


def _send_requester_reset_notice(
    *,
    email: str,
    display_name: str | None = None,
    base_url: str = DEFAULT_FRONTEND_BASE_URL,
) -> bool:
    """Tell the person who asked for a reset that an administrator will assign the password."""
    target_email = str(email or "").lower().strip()
    admin_email = _admin_reset_email()
    if not target_email or _same_inbox(target_email, admin_email):
        return False
    name = (display_name or "").strip() or "there"
    login_url = f"{base_url.rstrip('/')}/login"
    subject = "LeanChem Connect — we received your password reset request"
    html = f"""
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;">
      <p>Hello {_esc(name)},</p>
      <p>We received a password reset request for your LeanChem Connect account <strong>{_esc(target_email)}</strong>.</p>
      <p>An administrator will assign a new password. You will get another email when it is ready. The new password is not included in email.</p>
      <p>After you receive it, sign in here: <a href="{login_url}">{login_url}</a></p>
      <p>If you did not ask for this, contact your administrator.</p>
      <p>— LeanChem Connect</p>
    </div>
    """
    text = (
        f"Hello {name},\n\n"
        f"We received a password reset request for {target_email}.\n"
        "An administrator will assign a new password and email you when it is ready. "
        "The new password is not included in email.\n\n"
        f"Sign in here after you receive it: {login_url}\n\n"
        "If you did not ask for this, contact your administrator."
    )
    try:
        send_email(to=target_email, subject=subject, html=html, text=text)
        return True
    except Exception:
        return False


def _reset_delivery_message(
    *,
    target_email: str,
    admin_email: str,
    stored: bool,
    email_sent: bool,
    telegram_sent: bool,
    requester_email_sent: bool = False,
) -> str:
    requester_note = (
        f" A confirmation was emailed to {target_email}."
        if requester_email_sent
        else ""
    )
    if stored and email_sent:
        return (
            f"The password reset for {target_email} is waiting on the Employees page. "
            f"A link was also emailed to {admin_email}.{requester_note}"
        )
    if stored and telegram_sent:
        return (
            f"The password reset for {target_email} is waiting on the Employees page. "
            f"Email to {admin_email} could not be sent, so a Telegram alert was sent instead.{requester_note}"
        )
    if stored:
        return (
            f"The password reset for {target_email} is waiting on the Employees page. "
            f"Email to {admin_email} could not be sent. Sign in as the administrator and assign the password there.{requester_note}"
        )
    if email_sent:
        return (
            f"A password reset link for {target_email} has been sent to {admin_email} "
            f"so a new password can be assigned.{requester_note}"
        )
    if telegram_sent:
        return (
            f"A Telegram alert with the reset link for {target_email} was sent. "
            f"Email to {admin_email} could not be delivered.{requester_note}"
        )
    return f"Could not deliver the password reset for {target_email}."


def request_password_reset_link(
    *,
    supabase: Client,
    anon_supabase: Client | None = None,
    email: str,
    display_name: str | None = None,
    reason: str = "forgot_password",
    redirect_base: str | None = None,
) -> dict:
    """
    Generate a signed reset link for `email` and send it to katysolomon95@gmail.com
    so the administrator can assign a new password.
    """
    target_email = str(email or "").lower().strip()
    if not target_email:
        raise ValueError("Email address is required.")
    _ = anon_supabase

    admin_email = _admin_reset_email()
    base_url = (redirect_base or "").strip().rstrip("/") or DEFAULT_FRONTEND_BASE_URL
    token = create_password_reset_token(
        email=target_email,
        display_name=display_name,
        reason=reason,
    )
    reset_link = f"{base_url}/auth/set-password?token={token}"
    employees_link = f"{base_url}/admin/employees"
    stored = record_pending_password_reset(
        supabase,
        email=target_email,
        display_name=display_name,
        reason=reason,
        token=token,
    )

    reason_label = (
        "Forgot password (login screen)"
        if reason == "forgot_password"
        else "Password change request"
    )
    account_label = f"{display_name} ({target_email})" if display_name else target_email

    subject = f"LeanChem Connect — Password reset link for {target_email}"
    html = f"""
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;">
      <h2 style="margin:0 0 12px;color:#0f172a;">Password Reset / Assignment Request</h2>
      <p style="margin:0 0 12px;line-height:1.5;">
        A user has requested to reset or change their LeanChem Connect password.
      </p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin:16px 0;">
        <p style="margin:0 0 6px;"><strong>Employee:</strong> {_esc(account_label)}</p>
        <p style="margin:0 0 6px;"><strong>Email:</strong> {_esc(target_email)}</p>
        <p style="margin:0;"><strong>Request Type:</strong> {_esc(reason_label)}</p>
      </div>
      <p style="margin:16px 0;">
        Sign in and open <a href="{employees_link}">Employees</a> to assign a password for <strong>{_esc(target_email)}</strong>.
        The backup link below opens the same assignment page directly:
      </p>
      <p style="margin:24px 0;">
        <a href="{reset_link}" style="display:inline-block;background:#0284c7;color:#ffffff;font-weight:600;text-decoration:none;padding:12px 22px;border-radius:8px;">
          Assign New Password
        </a>
      </p>
      <p style="font-size:12px;color:#475569;word-break:break-all;">
        Or copy and paste this link into your browser:<br/>
        <a href="{reset_link}">{reset_link}</a>
      </p>
      <p style="font-size:12px;color:#64748b;margin-top:20px;">
        This link expires in {RESET_TOKEN_TTL_HOURS} hours.
      </p>
    </div>
    """
    text = (
        f"Password Reset / Assignment Request for {account_label}\n"
        f"Request Type: {reason_label}\n\n"
        f"Assign the password from Employees:\n{employees_link}\n\n"
        f"Or open this backup link for {target_email}:\n"
        f"{reset_link}\n\n"
        f"This request expires in {RESET_TOKEN_TTL_HOURS} hours."
    )

    email_sent = False
    telegram_sent = False
    requester_email_sent = _send_requester_reset_notice(
        email=target_email,
        display_name=display_name,
        base_url=base_url,
    )
    last_error: Exception | None = None
    try:
        send_email(
            to=admin_email,
            subject=subject,
            html=html,
            text=text,
            reply_to=target_email,
        )
        email_sent = True
    except Exception as exc:
        last_error = exc

    # A Supabase recovery email would reset the administrator's own password and drop
    # this assignment link, so it is not used as a fallback.

    # Also deliver the reset link via Telegram (if configured) so the admin never misses it
    try:
        from app.services.telegram_service import send_telegram_message, telegram_configured

        if telegram_configured():
            tg_message = (
                f"🔐 Password Reset / Assignment Request\n\n"
                f"👤 Employee: {account_label}\n"
                f"📧 Email: {target_email}\n"
                f"📌 Type: {reason_label}\n\n"
                f"🔗 Assign it on Employees:\n{employees_link}\n\n"
                f"Backup link:\n{reset_link}"
            )
            telegram_sent = bool(send_telegram_message(tg_message))
    except Exception:
        pass

    if not stored and not email_sent and not telegram_sent:
        if isinstance(last_error, EmailNotConfiguredError):
            raise last_error
        detail = f": {last_error}" if last_error is not None else "."
        raise RuntimeError(
            f"Failed to save or send the password reset for {target_email}{detail}"
        ) from last_error

    return {
        "message": _reset_delivery_message(
            target_email=target_email,
            admin_email=admin_email,
            stored=stored,
            email_sent=email_sent,
            telegram_sent=telegram_sent,
            requester_email_sent=requester_email_sent,
        ),
        "admin_email": admin_email,
        "target_email": target_email,
        "email_sent": email_sent,
        "telegram_sent": telegram_sent,
        "requester_email_sent": requester_email_sent,
        "stored": stored,
        "expires_in_hours": RESET_TOKEN_TTL_HOURS,
    }


def admin_set_user_password(
    *,
    supabase: Client,
    email: str,
    new_password: str,
    display_name: str | None = None,
) -> dict:
    """Create or update a Supabase Auth user and set their password. Admin use only."""
    if len(new_password) < 8:
        raise ValueError("Password must be at least 8 characters long")

    target_email = str(email or "").lower().strip()
    if not target_email or "@" not in target_email:
        raise ValueError("A valid email address is required.")

    now_iso = datetime.now(timezone.utc).isoformat()
    auth_user = _find_auth_user_by_email(supabase, target_email)
    if auth_user is not None:
        user_id = _user_id(auth_user)
        meta = _fresh_user_metadata(supabase, user_id)
        cleaned_meta = {
            k: v
            for k, v in meta.items()
            if k not in (META_CODE_HASH, META_EXPIRES, META_NEW_PASSWORD_HASH)
        }
        cleaned_meta["password_set"] = True
        cleaned_meta["password_set_at"] = now_iso
        if display_name and not cleaned_meta.get("full_name"):
            cleaned_meta["full_name"] = display_name
        supabase.auth.admin.update_user_by_id(
            user_id,
            {
                "password": new_password,
                "email_confirm": True,
                "user_metadata": cleaned_meta,
            },
        )
    else:
        user_meta: dict = {
            "password_set": True,
            "password_set_at": now_iso,
        }
        if display_name:
            user_meta["full_name"] = display_name
        supabase.auth.admin.create_user(
            {
                "email": target_email,
                "password": new_password,
                "email_confirm": True,
                "user_metadata": user_meta,
            }
        )

    _clear_pending_reset_on_admin(supabase, email=target_email)
    _send_password_changed_notification(email=target_email, display_name=display_name)

    return {
        "message": f"Password assigned for {target_email}.",
        "email": target_email,
    }


def assign_password_with_token(
    *,
    supabase: Client,
    token: str,
    new_password: str,
    display_name: str | None = None,
) -> dict:
    """
    Verify the admin reset token and assign `new_password` to the target user in Supabase Auth.
    """
    if len(new_password) < 8:
        raise ValueError("Password must be at least 8 characters long")

    payload = verify_password_reset_token(token)
    target_email = str(payload["email"]).lower().strip()
    nonce = str(payload.get("nonce") or "")
    resolved_name = display_name or payload.get("name") or None
    now_iso = datetime.now(timezone.utc).isoformat()

    auth_user = _find_auth_user_by_email(supabase, target_email)
    if auth_user is not None:
        user_id = _user_id(auth_user)
        meta = _fresh_user_metadata(supabase, user_id)
        if nonce and meta.get(META_LAST_RESET_NONCE) == nonce:
            raise ValueError("This reset link has already been used. Please request a new reset link.")
        cleaned_meta = {
            k: v
            for k, v in meta.items()
            if k not in (META_CODE_HASH, META_EXPIRES, META_NEW_PASSWORD_HASH)
        }
        cleaned_meta["password_set"] = True
        cleaned_meta["password_set_at"] = now_iso
        if nonce:
            cleaned_meta[META_LAST_RESET_NONCE] = nonce
        if resolved_name and not cleaned_meta.get("full_name"):
            cleaned_meta["full_name"] = resolved_name

        supabase.auth.admin.update_user_by_id(
            user_id,
            {
                "password": new_password,
                "email_confirm": True,
                "user_metadata": cleaned_meta,
            },
        )
    else:
        # Target employee does not have an auth.users record yet — create it with the assigned password
        user_meta: dict = {
            "password_set": True,
            "password_set_at": now_iso,
        }
        if nonce:
            user_meta[META_LAST_RESET_NONCE] = nonce
        if resolved_name:
            user_meta["full_name"] = resolved_name

        supabase.auth.admin.create_user(
            {
                "email": target_email,
                "password": new_password,
                "email_confirm": True,
                "user_metadata": user_meta,
            }
        )

    _clear_pending_reset_on_admin(supabase, token, email=target_email)
    _send_password_changed_notification(email=target_email, display_name=resolved_name)

    return {
        "message": f"New password has been assigned for {target_email}.",
        "email": target_email,
    }


def _send_password_changed_notification(
    *,
    email: str,
    display_name: str | None = None,
) -> bool:
    """Tell the administrator and the account owner that the password was updated."""
    admin_email = _admin_reset_email()
    target_email = str(email or "").lower().strip()
    name = display_name or target_email
    sent = False
    subject = f"LeanChem Connect — password updated for {target_email}"
    html = f"""
    <p>Hello,</p>
    <p>This confirms that the password for LeanChem Connect account <strong>{_esc(name)}</strong> (<strong>{_esc(target_email)}</strong>) was updated successfully.</p>
    <p>— LeanChem Connect</p>
    """
    text = f"The LeanChem Connect password for {target_email} was updated successfully."
    try:
        send_email(to=admin_email, subject=subject, html=html, text=text)
        sent = True
    except Exception:
        sent = False

    if target_email and not _same_inbox(target_email, admin_email):
        login_url = f"{DEFAULT_FRONTEND_BASE_URL}/login"
        user_subject = "LeanChem Connect — your password was updated"
        user_html = f"""
        <p>Hello {_esc(name)},</p>
        <p>Your LeanChem Connect password for <strong>{_esc(target_email)}</strong> was updated.</p>
        <p>Sign in with the password your administrator gave you: <a href="{login_url}">{login_url}</a></p>
        <p>The password itself is not sent by email. If you did not ask for this change, contact your administrator.</p>
        <p>— LeanChem Connect</p>
        """
        user_text = (
            f"Hello {name},\n\n"
            f"Your LeanChem Connect password for {target_email} was updated.\n"
            f"Sign in with the password your administrator gave you: {login_url}\n\n"
            "The password itself is not sent by email. "
            "If you did not ask for this change, contact your administrator."
        )
        try:
            send_email(
                to=target_email,
                subject=user_subject,
                html=user_html,
                text=user_text,
            )
            sent = True
        except Exception:
            pass
    return sent


def _apply_new_password(
    *,
    supabase: Client,
    user_id: str,
    new_password: str,
) -> None:
    meta = _fresh_user_metadata(supabase, user_id)
    cleaned_meta = {
        k: v
        for k, v in meta.items()
        if k
        not in (META_CODE_HASH, META_EXPIRES, META_NEW_PASSWORD_HASH)
    }
    cleaned_meta["password_set"] = True
    cleaned_meta["password_set_at"] = datetime.now(timezone.utc).isoformat()

    supabase.auth.admin.update_user_by_id(
        user_id,
        {
            "password": new_password,
            "user_metadata": cleaned_meta,
        },
    )


def change_password_with_current(
    *,
    supabase: Client,
    anon_supabase: Client,
    user: object,
    current_password: str,
    new_password: str,
    display_name: str | None = None,
) -> dict:
    """
    Verify current password, update to new password, and email a confirmation (if configured).
    No verification code — current password is sufficient proof.
    """
    if len(new_password) < 8:
        raise ValueError("Password must be at least 8 characters long")
    if current_password == new_password:
        raise ValueError("New password must be different from your current password.")

    user_id = _user_id(user)
    email = _user_email(user)

    try:
        sign_in = anon_supabase.auth.sign_in_with_password(
            {"email": email, "password": current_password}
        )
    except Exception as exc:
        raise ValueError("Current password is incorrect.") from exc

    if not sign_in or not getattr(sign_in, "user", None):
        raise ValueError("Current password is incorrect.")

    _apply_new_password(supabase=supabase, user_id=user_id, new_password=new_password)
    email_sent = _send_password_changed_notification(email=email, display_name=display_name)

    result: dict = {"message": "Password updated successfully."}
    if email_sent:
        result["email_sent"] = True
    else:
        result["email_sent"] = False
        result["notice"] = (
            "Password updated. Confirmation email was not sent (email provider not configured)."
        )
    return result


def request_password_change_with_current(
    *,
    supabase: Client,
    anon_supabase: Client,
    user: object,
    current_password: str,
    new_password: str,
    display_name: str | None = None,
) -> dict:
    """
    Verify current password, then email a 6-digit code. New password is bound to this
    request and must match on confirm.
    """
    if len(new_password) < 8:
        raise ValueError("Password must be at least 8 characters long")
    if current_password == new_password:
        raise ValueError("New password must be different from your current password.")

    user_id = _user_id(user)
    email = _user_email(user)

    try:
        sign_in = anon_supabase.auth.sign_in_with_password(
            {"email": email, "password": current_password}
        )
    except Exception as exc:
        raise ValueError("Current password is incorrect.") from exc

    if not sign_in or not getattr(sign_in, "user", None):
        raise ValueError("Current password is incorrect.")

    code = _generate_code()
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=CODE_TTL_MINUTES)

    meta = _fresh_user_metadata(supabase, user_id)
    meta[META_CODE_HASH] = _hash_code(code)
    meta[META_EXPIRES] = expires_at.isoformat()
    meta[META_NEW_PASSWORD_HASH] = _hash_new_password(new_password)

    supabase.auth.admin.update_user_by_id(user_id, {"user_metadata": meta})

    admin_email = _admin_reset_email()
    token = create_password_reset_token(
        email=email,
        display_name=display_name,
        reason="change_password",
    )
    reset_link = f"{DEFAULT_FRONTEND_BASE_URL}/auth/set-password?token={token}"
    record_pending_password_reset(
        supabase,
        email=email,
        display_name=display_name,
        reason="change_password",
        token=token,
    )
    _send_requester_reset_notice(email=email, display_name=display_name)

    name = display_name or email
    subject = f"LeanChem Connect — password change / reset link for {email}"
    html = f"""
    <p>Hello,</p>
    <p><strong>{name}</strong> (<strong>{email}</strong>) requested to change their LeanChem Connect password.</p>
    <p>Click the link below to assign a new password for <strong>{email}</strong>:</p>
    <p><a href="{reset_link}" style="display:inline-block;background:#0284c7;color:#ffffff;font-weight:600;text-decoration:none;padding:10px 18px;border-radius:8px;">Assign New Password</a></p>
    <p style="font-size:12px;color:#475569;word-break:break-all;"><a href="{reset_link}">{reset_link}</a></p>
    <p>Verification code (if completing in-app): <strong style="font-size:20px;letter-spacing:3px;">{code}</strong> (expires in {CODE_TTL_MINUTES} minutes).</p>
    <p>— LeanChem Connect</p>
    """
    text = (
        f"Password change requested for {email}.\n"
        f"Assign a new password here: {reset_link}\n"
        f"Verification code: {code} (expires in {CODE_TTL_MINUTES} minutes)."
    )

    try:
        send_email(to=admin_email, subject=subject, html=html, text=text, reply_to=email)
    except EmailNotConfiguredError:
        raise
    except Exception as exc:
        raise RuntimeError(f"Failed to send verification email: {exc}") from exc

    return {
        "message": f"Password reset link and verification sent to {admin_email}.",
        "admin_email": admin_email,
        "expires_in_minutes": CODE_TTL_MINUTES,
        "email_sent": True,
    }


def request_password_change_verification(
    *,
    supabase: Client,
    user: object,
    display_name: str | None = None,
) -> dict:
    user_id = _user_id(user)
    email = _user_email(user)
    code = _generate_code()
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=CODE_TTL_MINUTES)

    meta = _user_metadata(user)
    meta[META_CODE_HASH] = _hash_code(code)
    meta[META_EXPIRES] = expires_at.isoformat()

    supabase.auth.admin.update_user_by_id(user_id, {"user_metadata": meta})

    admin_email = _admin_reset_email()
    token = create_password_reset_token(
        email=email,
        display_name=display_name,
        reason="change_password",
    )
    reset_link = f"{DEFAULT_FRONTEND_BASE_URL}/auth/set-password?token={token}"
    record_pending_password_reset(
        supabase,
        email=email,
        display_name=display_name,
        reason="change_password",
        token=token,
    )
    _send_requester_reset_notice(email=email, display_name=display_name)

    name = display_name or email
    subject = f"LeanChem Connect — password reset link for {email}"
    html = f"""
    <p>Hello,</p>
    <p><strong>{name}</strong> (<strong>{email}</strong>) requested to change their LeanChem Connect password.</p>
    <p>Click the link below to assign a new password for <strong>{email}</strong>:</p>
    <p><a href="{reset_link}" style="display:inline-block;background:#0284c7;color:#ffffff;font-weight:600;text-decoration:none;padding:10px 18px;border-radius:8px;">Assign New Password</a></p>
    <p style="font-size:12px;color:#475569;word-break:break-all;"><a href="{reset_link}">{reset_link}</a></p>
    <p>Verification code: <strong style="font-size:20px;letter-spacing:3px;">{code}</strong> (expires in {CODE_TTL_MINUTES} minutes).</p>
    <p>— LeanChem Connect</p>
    """
    text = (
        f"Password change requested for {email}.\n"
        f"Assign a new password here: {reset_link}\n"
        f"Verification code: {code} (expires in {CODE_TTL_MINUTES} minutes)."
    )

    try:
        send_email(to=admin_email, subject=subject, html=html, text=text, reply_to=email)
    except EmailNotConfiguredError:
        raise
    except Exception as exc:
        raise RuntimeError(f"Failed to send verification email: {exc}") from exc

    return {
        "message": f"Password reset link sent to {admin_email}.",
        "admin_email": admin_email,
        "expires_in_minutes": CODE_TTL_MINUTES,
    }


def _fresh_user_metadata(supabase: Client, user_id: str) -> dict:
    """Load latest user_metadata from Supabase (JWT may be stale after request step)."""
    response = supabase.auth.admin.get_user_by_id(user_id)
    if not response or not response.user:
        raise ValueError("User not found")
    auth_user = response.user
    meta = getattr(auth_user, "user_metadata", None) or {}
    return dict(meta) if meta else {}


def confirm_password_change(
    *,
    supabase: Client,
    user: object,
    verification_code: str,
    new_password: str,
    display_name: str | None = None,
) -> dict:
    if len(new_password) < 8:
        raise ValueError("Password must be at least 8 characters long")

    user_id = _user_id(user)
    email = _user_email(user)
    meta = _fresh_user_metadata(supabase, user_id)

    stored_hash = meta.get(META_CODE_HASH)
    expires_raw = meta.get(META_EXPIRES)
    if not stored_hash or not expires_raw:
        raise ValueError("No pending password change. Request a new verification code.")

    try:
        expires_at = datetime.fromisoformat(str(expires_raw).replace("Z", "+00:00"))
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
    except ValueError as exc:
        raise ValueError("Invalid verification state. Request a new code.") from exc

    if datetime.now(timezone.utc) > expires_at:
        raise ValueError("Verification code expired. Request a new code.")

    code = verification_code.strip()
    if not code.isdigit() or len(code) != 6:
        raise ValueError("Invalid verification code format.")

    if _hash_code(code) != stored_hash:
        raise ValueError("Incorrect verification code.")

    pending_new_hash = meta.get(META_NEW_PASSWORD_HASH)
    if pending_new_hash and _hash_new_password(new_password) != pending_new_hash:
        raise ValueError(
            "New password does not match the one you entered before the verification code was sent."
        )

    _apply_new_password(supabase=supabase, user_id=user_id, new_password=new_password)
    _send_password_changed_notification(email=email, display_name=display_name)

    return {"message": "Password updated successfully."}
