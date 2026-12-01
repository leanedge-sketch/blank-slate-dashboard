import { useEffect, useRef, useState } from "react";
import { ChevronDown, KeyRound, User, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import { fetchPendingPasswordResets } from "../services/api";
import { ChangePasswordModal } from "./ChangePasswordModal";

function displayLabel(
  employeeData: { name?: string; email: string } | null,
  userEmail?: string | null,
): string {
  if (employeeData?.name?.trim()) {
    return employeeData.name.trim();
  }
  return employeeData?.email || userEmail || "User";
}

function initials(label: string): string {
  const parts = label.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

export function UserProfileMenu() {
  const { user, employeeData, employeeRole } = useAuth();
  const [open, setOpen] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [pendingResets, setPendingResets] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const email = employeeData?.email || user?.email || "";
  const name =
    employeeData?.name?.trim() ||
    (typeof user?.user_metadata?.full_name === "string"
      ? user.user_metadata.full_name.trim()
      : "") ||
    (typeof user?.user_metadata?.name === "string"
      ? user.user_metadata.name.trim()
      : "") ||
    "";
  const label = displayLabel(employeeData, user?.email);

  useEffect(() => {
    if (employeeRole !== "admin") {
      setPendingResets(0);
      return;
    }
    let cancelled = false;
    fetchPendingPasswordResets()
      .then((rows) => {
        if (!cancelled) setPendingResets(rows.length);
      })
      .catch(() => {
        if (!cancelled) setPendingResets(0);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeRole]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  return (
    <>
      <div className="user-profile-menu" ref={menuRef}>
        <button
          type="button"
          className="user-profile-trigger"
          onClick={() => {
            setOpen((v) => {
              const next = !v;
              if (next && employeeRole === "admin") {
                void fetchPendingPasswordResets({ fresh: true })
                  .then((rows) => setPendingResets(rows.length))
                  .catch(() => setPendingResets(0));
              }
              return next;
            });
          }}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label="Profile menu"
        >
          <span className="user-profile-avatar" aria-hidden>
            {initials(label)}
          </span>
          <span className="user-profile-label">Profile</span>
          {pendingResets > 0 && (
            <span className="user-profile-alert" title="Password resets waiting">
              {pendingResets}
            </span>
          )}
          <ChevronDown
            className={`user-profile-chevron ${open ? "is-open" : ""}`}
            size={14}
          />
        </button>

        {open && (
          <div className="user-profile-dropdown" role="menu">
            <div className="user-profile-dropdown-header" role="none">
              <User className="user-profile-dropdown-icon" size={16} />
              <div className="user-profile-dropdown-identity">
                <span className="user-profile-dropdown-label">Signed in as</span>
                {name ? (
                  <>
                    <span className="user-profile-dropdown-field-label">Name</span>
                    <span className="user-profile-dropdown-value">{name}</span>
                  </>
                ) : null}
                {email ? (
                  <>
                    <span className="user-profile-dropdown-field-label">Email</span>
                    <span
                      className={
                        name
                          ? "user-profile-dropdown-email"
                          : "user-profile-dropdown-value"
                      }
                    >
                      {email}
                    </span>
                  </>
                ) : (
                  <span className="user-profile-dropdown-value">{label}</span>
                )}
              </div>
            </div>
            <hr className="user-profile-dropdown-divider" />
            {employeeRole === "admin" && (
              <Link
                to="/admin/employees"
                className="user-profile-dropdown-item"
                role="menuitem"
                onClick={() => setOpen(false)}
              >
                <Users size={16} />
                Employees
                {pendingResets > 0 ? ` · ${pendingResets} reset${pendingResets === 1 ? "" : "s"}` : ""}
              </Link>
            )}
            <button
              type="button"
              className="user-profile-dropdown-item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                setShowChangePassword(true);
              }}
            >
              <KeyRound size={16} />
              Change password
            </button>
          </div>
        )}
      </div>

      {showChangePassword && (
        <ChangePasswordModal onClose={() => setShowChangePassword(false)} />
      )}
    </>
  );
}
