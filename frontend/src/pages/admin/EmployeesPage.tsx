import { FormEvent, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import {
  EmployeeRecord,
  PendingPasswordReset,
  completePasswordReset,
  dismissPasswordReset,
  fetchEmployees,
  fetchPendingPasswordResets,
  saveEmployee,
  setEmployeePassword,
} from "../../services/api";

const ROLES = [
  "admin",
  "product manager",
  "sales and stock",
  "sales",
  "logistic",
];

function reasonLabel(reason?: string | null): string {
  if (reason === "change_password") return "Change password";
  return "Forgot password";
}

function requestedWhen(value?: string | null): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString();
}

function errorText(err: unknown): string {
  const detail =
    err && typeof err === "object" && "response" in err
      ? (err as { response?: { data?: { detail?: string } } }).response?.data?.detail
      : null;
  return detail || (err instanceof Error ? err.message : "Request failed.");
}

export function EmployeesPage() {
  const { employeeRole } = useAuth();
  const [rows, setRows] = useState<EmployeeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("sales");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [passwordFor, setPasswordFor] = useState<string | null>(null);
  const [nextPassword, setNextPassword] = useState("");
  const [pending, setPending] = useState<PendingPasswordReset[]>([]);
  const [pendingPassword, setPendingPassword] = useState<Record<string, string>>({});
  const [pendingBusy, setPendingBusy] = useState<string | null>(null);

  async function loadPending() {
    try {
      setPending(await fetchPendingPasswordResets({ fresh: true }));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [employeesResult, requestsResult] = await Promise.allSettled([
        fetchEmployees(),
        fetchPendingPasswordResets({ fresh: true }),
      ]);
      if (employeesResult.status === "fulfilled") {
        setRows(employeesResult.value);
      } else {
        setError(errorText(employeesResult.reason));
      }
      if (requestsResult.status === "fulfilled") {
        setPending(requestsResult.value);
      } else if (employeesResult.status === "fulfilled") {
        setError(errorText(requestsResult.reason));
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (employeeRole === "admin") {
      void load();
    } else {
      setLoading(false);
    }
  }, [employeeRole]);

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await saveEmployee({
        email: email.trim(),
        name: name.trim(),
        role,
        password: password.trim() || undefined,
      });
      setNotice(
        result.password_assigned
          ? `Saved ${result.employee.email} and assigned a password.`
          : `Saved ${result.employee.email}. They can still use Forgot password if they need a reset link.`,
      );
      setEmail("");
      setName("");
      setPassword("");
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function onAssign(target: string) {
    setError(null);
    setNotice(null);
    try {
      await setEmployeePassword({ email: target, new_password: nextPassword });
      setNotice(`New password assigned for ${target}.`);
      setPasswordFor(null);
      setNextPassword("");
      await loadPending();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function onCompleteReset(request: PendingPasswordReset) {
    const passwordValue = (pendingPassword[request.email] || "").trim();
    if (passwordValue.length < 8) {
      setError("Password must be at least 8 characters long");
      return;
    }
    setPendingBusy(request.email);
    setError(null);
    setNotice(null);
    try {
      await completePasswordReset({
        email: request.email,
        new_password: passwordValue,
      });
      setNotice(`New password assigned for ${request.email}. They can sign in now.`);
      setPendingPassword((current) => ({ ...current, [request.email]: "" }));
      await loadPending();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPendingBusy(null);
    }
  }

  async function onDismissReset(request: PendingPasswordReset) {
    setPendingBusy(request.email);
    setError(null);
    setNotice(null);
    try {
      await dismissPasswordReset(request.email);
      setNotice(`Dismissed the reset request for ${request.email}.`);
      await loadPending();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPendingBusy(null);
    }
  }

  if (employeeRole !== "admin") {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-slate-700">
        <h1 className="text-2xl font-semibold text-slate-900">Employees</h1>
        <p className="mt-2">Only an admin can add people and assign passwords.</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-semibold text-slate-900">Employees</h1>
      <p className="mt-1 text-sm text-slate-600">
        When someone uses Forgot password, the request shows up here and they
        get a confirmation email. Assign their new password from this page.
        They get another email when it is ready. The password itself is not
        emailed.
      </p>

      <section className="mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4">
        <h2 className="text-lg font-semibold text-slate-900">
          Password reset requests
          {pending.length > 0 ? ` (${pending.length})` : ""}
        </h2>
        {pending.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            No one is waiting for a password reset.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {pending.map((request) => (
              <li
                key={request.id || request.email}
                className="rounded-lg border border-amber-200 bg-white p-3"
              >
                <div className="text-sm text-slate-800">
                  <strong>{request.name || request.email}</strong>
                  {request.name ? (
                    <span className="text-slate-500"> · {request.email}</span>
                  ) : null}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {reasonLabel(request.reason)}
                  {requestedWhen(request.requested_at)
                    ? ` · ${requestedWhen(request.requested_at)}`
                    : ""}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={pendingPassword[request.email] || ""}
                    minLength={8}
                    onChange={(e) =>
                      setPendingPassword((current) => ({
                        ...current,
                        [request.email]: e.target.value,
                      }))
                    }
                    placeholder="New password (min 8)"
                    aria-label={`New password for ${request.email}`}
                    className="rounded border border-slate-300 px-2 py-1 text-sm"
                    disabled={pendingBusy === request.email}
                  />
                  <button
                    type="button"
                    className="rounded bg-slate-900 px-3 py-1 text-sm font-semibold text-white disabled:opacity-60"
                    disabled={pendingBusy === request.email}
                    onClick={() => void onCompleteReset(request)}
                  >
                    {pendingBusy === request.email ? "Saving…" : "Assign password"}
                  </button>
                  <button
                    type="button"
                    className="text-sm font-semibold text-slate-600"
                    disabled={pendingBusy === request.email}
                    onClick={() => void onDismissReset(request)}
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form
        onSubmit={onCreate}
        className="mt-6 grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2"
      >
        <label className="text-sm text-slate-700">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <label className="text-sm text-slate-700">
          Email
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <label className="text-sm text-slate-700">
          Role
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
          >
            {ROLES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm text-slate-700">
          Password (optional, min 8)
          <input
            type="text"
            value={password}
            minLength={8}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save employee"}
          </button>
        </div>
      </form>

      {notice && <p className="mt-4 text-sm text-emerald-700">{notice}</p>}
      {error && <p className="mt-4 text-sm text-rose-700">{error}</p>}

      <div className="mt-6 overflow-hidden rounded-xl border border-slate-200 bg-white">
        {loading ? (
          <p className="flex items-center gap-2 px-4 py-6 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading employees…
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Email</th>
                <th className="px-4 py-2 font-medium">Role</th>
                <th className="px-4 py-2 font-medium">Password</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.email} className="border-t border-slate-100">
                  <td className="px-4 py-3">{row.name || "—"}</td>
                  <td className="px-4 py-3">{row.email}</td>
                  <td className="px-4 py-3">{row.role}</td>
                  <td className="px-4 py-3">
                    {passwordFor === row.email ? (
                      <span className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={nextPassword}
                          minLength={8}
                          onChange={(e) => setNextPassword(e.target.value)}
                          placeholder="New password"
                          className="rounded border border-slate-300 px-2 py-1"
                        />
                        <button
                          type="button"
                          className="text-sm font-semibold text-slate-900"
                          onClick={() => void onAssign(row.email)}
                        >
                          Assign
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="text-sm font-semibold text-blue-700"
                        onClick={() => {
                          setPasswordFor(row.email);
                          setNextPassword("");
                        }}
                      >
                        Set password
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
