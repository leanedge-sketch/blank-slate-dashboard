"""
Authentication API Routes
=========================

HTTP endpoints for authentication and employee management:
- POST /api/v1/auth/check-employee  → Check if email exists in employees table
- GET  /api/v1/auth/me              → Get current user's employee info
"""
from fastapi import APIRouter, HTTPException, Depends, Query
from pydantic import BaseModel, Field
from supabase import Client
from app.database.connection import (
    get_supabase_client,
    get_supabase_admin_client,
    get_supabase_service_client,
)
from app.dependencies import get_current_user, require_employee_admin
from app.config import settings
from app.services.email_service import EmailNotConfiguredError
from app.services.password_change_service import (
    _admin_reset_email,
    _find_auth_user_by_email,
    admin_set_user_password,
    assign_password_with_token,
    change_password_with_current,
    confirm_password_change,
    request_password_change_verification,
    request_password_change_with_current,
    dismiss_pending_password_reset,
    list_pending_password_resets,
    request_password_reset_link,
    verify_password_reset_token,
)

router = APIRouter()

VALID_EMPLOYEE_ROLES = {
    "admin",
    "product manager",
    "sales and stock",
    "sales",
    "logistic",
}


def _normalize_email(email: str | None) -> str:
    return (email or "").lower().strip()


def _normalize_role(role: str | None) -> str | None:
    if not role:
        return None
    cleaned = str(role).strip().lower()
    if cleaned in VALID_EMPLOYEE_ROLES:
        return cleaned
    # Common aliases from Supabase metadata / admin UI
    aliases = {
        "product_manager": "product manager",
        "sales_and_stock": "sales and stock",
        "logistics": "logistic",
        "logistics_manager": "logistic",
    }
    return aliases.get(cleaned.replace(" ", "_"))


def _role_from_auth_metadata(user: dict) -> tuple[str | None, str | None]:
    """Read role/name hints from Supabase Auth user metadata."""
    user_meta = user.get("user_metadata") or {}
    app_meta = user.get("app_metadata") or {}
    if not isinstance(user_meta, dict):
        user_meta = {}
    if not isinstance(app_meta, dict):
        app_meta = {}

    role = _normalize_role(
        user_meta.get("role")
        or app_meta.get("role")
        or user_meta.get("employee_role")
        or app_meta.get("employee_role")
    )
    name = (
        user_meta.get("full_name")
        or user_meta.get("name")
        or app_meta.get("name")
        or app_meta.get("full_name")
    )
    if isinstance(name, str):
        name = name.strip() or None
    else:
        name = None

    is_employee = (
        user_meta.get("is_employee")
        or app_meta.get("is_employee")
        or user_meta.get("employee")
        or app_meta.get("employee")
    )
    if not role and is_employee in (True, "true", "1", 1):
        role = "sales"
    return role, name


def _upsert_employee_row(
    supabase: Client,
    email: str,
    role: str,
    name: str | None = None,
) -> dict | None:
    payload: dict = {"email": email, "role": role}
    if name:
        payload["name"] = name
    try:
        supabase.table("employees").upsert(payload, on_conflict="email").execute()
    except Exception as exc:
        print(f"[employees] upsert failed for {email!r}: {exc}")
    return _find_employee_row(supabase, email) or payload


def _provision_employee_for_auth_user(
    supabase: Client,
    user: dict,
) -> dict | None:
    """
    Ensure an employees row exists for a signed-in Supabase Auth user.
    Uses metadata role when present; otherwise defaults to sales when auto-provision is on.
    """
    email = _normalize_email(user.get("email"))
    if not email:
        return None

    existing = _find_employee_row(supabase, email)
    if existing:
        return existing

    meta_role, meta_name = _role_from_auth_metadata(user)
    role = meta_role
    if not role and settings.EMPLOYEE_AUTO_PROVISION_AUTH_USERS:
        role = "sales"
    if not role:
        return None

    print(f"[employees] provisioning {email!r} with role={role!r}")
    row = _upsert_employee_row(supabase, email, role, meta_name)
    if row:
        return row
    # Table missing or upsert blocked — still grant session access in-memory.
    return {"email": email, "role": role, "name": meta_name}


def _find_employee_row(supabase: Client, email: str) -> dict | None:
    """Match employees by normalized email (case/whitespace tolerant)."""
    lookup = _normalize_email(email)
    if not lookup:
        return None

    # Exact match first (fast path when emails are stored lowercase).
    exact = (
        supabase.table("employees")
        .select("email, role, name")
        .eq("email", lookup)
        .limit(1)
        .execute()
    )
    if exact.data:
        return exact.data[0]

    # Case-insensitive fallback for legacy rows.
    loose = (
        supabase.table("employees")
        .select("email, role, name")
        .ilike("email", lookup)
        .limit(20)
        .execute()
    )
    for row in loose.data or []:
        if _normalize_email(row.get("email")) == lookup:
            return row
    return None


def _employee_check_payload(employee: dict | None, email: str) -> dict:
    if employee:
        return {
            "is_employee": True,
            "email": employee["email"],
            "role": employee.get("role"),
            "name": employee.get("name"),
        }
    return {
        "is_employee": False,
        "email": email,
        "role": None,
        "name": None,
    }


class PasswordChangeBody(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)


class PasswordChangeConfirmBody(BaseModel):
    verification_code: str = Field(..., min_length=6, max_length=6)
    new_password: str = Field(..., min_length=8, max_length=128)


class PasswordResetRequestBody(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)
    reason: str = Field(default="forgot_password", max_length=64)
    redirect_base: str | None = Field(default=None, max_length=512)


class PasswordResetAssignBody(BaseModel):
    token: str = Field(..., min_length=10, max_length=2048)
    new_password: str = Field(..., min_length=8, max_length=128)


class EmployeeWriteBody(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)
    name: str | None = Field(default=None, max_length=200)
    role: str = Field(..., min_length=2, max_length=64)
    password: str | None = Field(default=None, max_length=128)


class EmployeePasswordBody(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)
    new_password: str = Field(..., min_length=8, max_length=128)


class PasswordResetDismissBody(BaseModel):
    email: str = Field(..., min_length=3, max_length=320)


def _employee_display_name(supabase: Client, email: str | None) -> str | None:
    if not email:
        return None
    try:
        row = (
            supabase.table("employees")
            .select("name")
            .eq("email", str(email).lower().strip())
            .execute()
        )
        if row.data:
            return row.data[0].get("name")
    except Exception:
        pass
    return None


@router.get("/health/openai")
async def openai_health():
    """Smoke-test OpenAI key configured on this deployment (Vercel)."""
    from app.services.ai_service import CHAT_MODEL, _api_key, _get_client, reset_openai_client

    key = _api_key()
    if not key:
        return {"ok": False, "detail": "OPENAI_API_KEY is not set on the server."}
    if len(key) < 20:
        return {
            "ok": False,
            "detail": "OPENAI_API_KEY looks truncated. Paste the full sk-proj-… key on Vercel.",
        }
    try:
        reset_openai_client()
        client = _get_client()
        client.chat.completions.create(
            model=CHAT_MODEL,
            messages=[{"role": "user", "content": "ok"}],
            max_tokens=2,
        )
        return {"ok": True, "model": CHAT_MODEL, "key_suffix": key[-4:]}
    except Exception as exc:
        return {"ok": False, "detail": str(exc)[:300]}


@router.get("/auth/public-config")
async def public_supabase_config():
    """
    Public Supabase URL + anon key for the browser client.
    The anon key is intended for client-side use; this avoids relying on
    VITE_* vars being present at frontend build time on Vercel.
    """
    if not settings.SUPABASE_URL or not settings.SUPABASE_KEY:
        raise HTTPException(
            status_code=503,
            detail="Server Supabase env missing: set SUPABASE_URL and SUPABASE_KEY on Vercel.",
        )
    return {"url": settings.SUPABASE_URL, "anon_key": settings.SUPABASE_KEY}


@router.get("/auth/check-employee")
async def check_employee_status(
    email: str = Query(..., description="Email address to check"),
    supabase: Client = Depends(get_supabase_admin_client),
):
    """
    Check if an email exists in the employees table.
    Uses service role when configured; otherwise anon (may return not found if RLS blocks).
    """
    try:
        lookup = _normalize_email(email)
        employee = _find_employee_row(supabase, lookup)
        print(f"[check-employee] lookup={lookup!r} found={employee is not None}")
        return _employee_check_payload(employee, lookup or email)
    except Exception as e:
        print(f"Error checking employee status: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to check employee status: {str(e)}"
        )


@router.get("/auth/verify-employee")
async def verify_employee_for_session(
    user: dict = Depends(get_current_user),
    supabase: Client = Depends(get_supabase_admin_client),
):
    """
    Verify the signed-in user's email against the employees table.
    Preferred after login when the public check-employee call returns false.
    """
    email = _normalize_email(user.get("email"))
    if not email:
        raise HTTPException(status_code=400, detail="User email not found in session")
    employee = _provision_employee_for_auth_user(supabase, user)
    if not employee:
        employee = _find_employee_row(supabase, email)
    return _employee_check_payload(employee, email)


@router.get("/auth/me")
async def get_current_employee_info(
    user: dict = Depends(get_current_user),
    supabase: Client = Depends(get_supabase_admin_client)
):
    """
    Get current authenticated user's employee information.
    """
    try:
        email = user.get("email")
        if not email:
            raise HTTPException(status_code=400, detail="User email not found")
        
        email_lower = _normalize_email(email)
        employee = _provision_employee_for_auth_user(supabase, user)
        if not employee:
            employee = _find_employee_row(supabase, email_lower)
        
        # Debug logging for local development
        import logging
        logger = logging.getLogger(__name__)
        logger.info(f"Checking employee status for email: {email_lower}")
        logger.info(f"Supabase URL: {supabase.url if hasattr(supabase, 'url') else 'N/A'}")
        logger.info(f"Employee found: {employee is not None}")
        
        if employee:
            return {
                "is_employee": True,
                "email": employee["email"],
                "role": employee.get("role"),
                "name": employee.get("name"),
                "user_id": user.get("id"),
            }
        else:
            # More helpful error message
            raise HTTPException(
                status_code=403,
                detail=f"Your email ({email_lower}) is not registered as an employee. Please contact an administrator to add you to the employees table."
            )
    except HTTPException:
        raise
    except Exception as e:
        print(f"Error getting employee info: {e}")
        raise HTTPException(
            status_code=500,
            detail=f"Failed to get employee information: {str(e)}"
        )


@router.post("/auth/change-password")
async def change_password(
    body: PasswordChangeBody,
    user=Depends(get_current_user),
    supabase: Client = Depends(get_supabase_service_client),
    anon_supabase: Client = Depends(get_supabase_client),
):
    """
    Change password in one step: verify current password, apply new password,
    and send a confirmation email when email is configured.
    """
    email = user.get("email") if isinstance(user, dict) else getattr(user, "email", None)
    display_name = _employee_display_name(supabase, email)

    try:
        return change_password_with_current(
            supabase=supabase,
            anon_supabase=anon_supabase,
            user=user,
            current_password=body.current_password,
            new_password=body.new_password,
            display_name=display_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/change-password/start")
async def start_change_password(
    body: PasswordChangeBody,
    user=Depends(get_current_user),
    supabase: Client = Depends(get_supabase_service_client),
    anon_supabase: Client = Depends(get_supabase_client),
):
    """
    Verify current password and email a 6-digit code to the signed-in user.
    Complete with POST /auth/change-password/confirm.
    """
    email = user.get("email") if isinstance(user, dict) else getattr(user, "email", None)
    display_name = _employee_display_name(supabase, email)

    try:
        return request_password_change_with_current(
            supabase=supabase,
            anon_supabase=anon_supabase,
            user=user,
            current_password=body.current_password,
            new_password=body.new_password,
            display_name=display_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except EmailNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/change-password/request")
async def request_change_password_code(
    user=Depends(get_current_user),
    supabase: Client = Depends(get_supabase_service_client),
):
    """
    Legacy: send a 6-digit verification code without verifying current password.
    Prefer POST /auth/change-password/start.
    """
    email = user.get("email") if isinstance(user, dict) else getattr(user, "email", None)
    display_name = _employee_display_name(supabase, email)

    try:
        return request_password_change_verification(
            supabase=supabase,
            user=user,
            display_name=display_name,
        )
    except EmailNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/change-password/confirm")
async def confirm_change_password(
    body: PasswordChangeConfirmBody,
    user=Depends(get_current_user),
    supabase: Client = Depends(get_supabase_service_client),
):
    """
    Verify the emailed code and set the new password.
    """
    email = user.get("email") if isinstance(user, dict) else getattr(user, "email", None)
    display_name = _employee_display_name(supabase, email)

    try:
        return confirm_password_change(
            supabase=supabase,
            user=user,
            verification_code=body.verification_code,
            new_password=body.new_password,
            display_name=display_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/password-reset/request")
async def request_admin_password_reset(
    body: PasswordResetRequestBody,
    supabase: Client = Depends(get_supabase_service_client),
    anon_supabase: Client = Depends(get_supabase_client),
):
    """
    When a user forgets their password or wants to change it, send a signed
    reset link to katysolomon95@gmail.com so a new password can be assigned.
    """
    lookup = _normalize_email(body.email)
    if not lookup:
        raise HTTPException(status_code=400, detail="Email address is required.")

    employee = _find_employee_row(supabase, lookup)
    is_admin_email = lookup == _normalize_email(_admin_reset_email())
    auth_user = None
    if not employee and not is_admin_email:
        try:
            auth_user = _find_auth_user_by_email(supabase, lookup)
        except Exception:
            auth_user = None

    if not employee and not is_admin_email and auth_user is None:
        raise HTTPException(
            status_code=403,
            detail="Access denied. Your email is not registered as an employee.",
        )

    display_name = (employee or {}).get("name") or _employee_display_name(supabase, lookup)

    try:
        return request_password_reset_link(
            supabase=supabase,
            anon_supabase=anon_supabase,
            email=lookup,
            display_name=display_name,
            reason=body.reason or "forgot_password",
            redirect_base=body.redirect_base,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except EmailNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.get("/auth/password-reset/verify")
async def verify_admin_password_reset_token(
    token: str = Query(..., description="Signed password reset token"),
    supabase: Client = Depends(get_supabase_admin_client),
):
    """
    Verify a signed password reset token and return the target employee info.
    """
    try:
        payload = verify_password_reset_token(token)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    target_email = _normalize_email(payload.get("email"))
    employee = _find_employee_row(supabase, target_email)
    display_name = (
        (employee or {}).get("name")
        or payload.get("name")
        or _employee_display_name(supabase, target_email)
    )
    return {
        "valid": True,
        "email": target_email,
        "name": display_name,
        "role": (employee or {}).get("role"),
        "reason": payload.get("reason") or "forgot_password",
    }


@router.post("/auth/password-reset/assign")
async def assign_password_from_reset_token(
    body: PasswordResetAssignBody,
    supabase: Client = Depends(get_supabase_service_client),
):
    """
    Assign a new password to the target user using the signed reset token sent to katysolomon95@gmail.com.
    """
    try:
        payload = verify_password_reset_token(body.token)
        target_email = _normalize_email(payload.get("email"))
        display_name = _employee_display_name(supabase, target_email) or payload.get("name")
        return assign_password_with_token(
            supabase=supabase,
            token=body.token,
            new_password=body.new_password,
            display_name=display_name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.get("/auth/password-reset/pending")
async def list_admin_password_resets(
    _admin: dict = Depends(require_employee_admin),
    supabase: Client = Depends(get_supabase_service_client),
):
    """List password reset requests an administrator can complete from Employees."""
    try:
        return {"requests": list_pending_password_resets(supabase)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/password-reset/complete")
async def complete_admin_password_reset(
    body: EmployeePasswordBody,
    _admin: dict = Depends(require_employee_admin),
    supabase: Client = Depends(get_supabase_service_client),
):
    """Assign a password for someone who asked for a reset. Admin only."""
    email = _normalize_email(body.email)
    match = next(
        (
            item
            for item in list_pending_password_resets(supabase)
            if item.get("email") == email
        ),
        None,
    )
    if match is None:
        raise HTTPException(
            status_code=404,
            detail="No pending password reset for that email.",
        )
    try:
        return admin_set_user_password(
            supabase=supabase,
            email=email,
            new_password=body.new_password,
            display_name=match.get("name"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/password-reset/dismiss")
async def dismiss_admin_password_reset(
    body: PasswordResetDismissBody,
    _admin: dict = Depends(require_employee_admin),
    supabase: Client = Depends(get_supabase_service_client),
):
    """Remove a reset request without changing the password. Admin only."""
    email = _normalize_email(body.email)
    try:
        removed = dismiss_pending_password_reset(supabase, email=email)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if not removed:
        raise HTTPException(
            status_code=404,
            detail="No pending password reset for that email.",
        )
    return {"message": f"Dismissed the password reset for {email}.", "email": email}


@router.get("/auth/employees")
async def list_employees(
    _admin: dict = Depends(require_employee_admin),
    supabase: Client = Depends(get_supabase_service_client),
):
    """List LeanChem employees. Admin only."""
    try:
        rows = (
            supabase.table("employees")
            .select("email, name, role")
            .limit(500)
            .execute()
        )
        employees = []
        for row in rows.data or []:
            employees.append(
                {
                    "email": _normalize_email(row.get("email")),
                    "name": row.get("name"),
                    "role": _normalize_role(row.get("role")) or row.get("role"),
                }
            )
        employees.sort(key=lambda item: (item.get("name") or item["email"] or "").lower())
        return {"employees": employees}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.post("/auth/employees")
async def save_employee(
    body: EmployeeWriteBody,
    _admin: dict = Depends(require_employee_admin),
    supabase: Client = Depends(get_supabase_service_client),
):
    """Add or update an employee, and optionally assign their sign-in password."""
    email = _normalize_email(body.email)
    role = _normalize_role(body.role)
    if not email or "@" not in email:
        raise HTTPException(status_code=400, detail="A valid email address is required.")
    if not role:
        raise HTTPException(
            status_code=400,
            detail="Role must be admin, product manager, sales and stock, sales, or logistic.",
        )
    name = (body.name or "").strip() or None
    row = _upsert_employee_row(supabase, email, role, name)
    password_assigned = False
    if body.password:
        try:
            admin_set_user_password(
                supabase=supabase,
                email=email,
                new_password=body.password,
                display_name=name,
            )
            password_assigned = True
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {
        "employee": {
            "email": email,
            "name": (row or {}).get("name") or name,
            "role": role,
        },
        "password_assigned": password_assigned,
    }


@router.post("/auth/employees/password")
async def set_employee_password(
    body: EmployeePasswordBody,
    _admin: dict = Depends(require_employee_admin),
    supabase: Client = Depends(get_supabase_service_client),
):
    """Assign a new password for an existing employee. Admin only."""
    email = _normalize_email(body.email)
    employee = _find_employee_row(supabase, email)
    if not employee:
        raise HTTPException(status_code=404, detail="That email is not an employee.")
    try:
        return admin_set_user_password(
            supabase=supabase,
            email=email,
            new_password=body.new_password,
            display_name=employee.get("name"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

