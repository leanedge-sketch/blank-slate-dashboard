import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import { useCanView } from "../../hooks/usePermissions";
import { fetchPendingPasswordResets } from "../../services/api";

const dockItems: {
  label: string;
  to: string;
  section: "crm" | "pms" | "sales" | "stock" | "reports" | "rfqs" | "logistics" | null;
  match: (path: string) => boolean;
}[] = [
  { label: "Home", to: "/", section: null, match: (p) => p === "/" },
  { label: "CRM", to: "/crm", section: "crm", match: (p) => p.startsWith("/crm") },
  { label: "PMS", to: "/pms", section: "pms", match: (p) => p.startsWith("/pms") },
  {
    label: "Procurement",
    to: "/finance/import",
    section: "pms",
    match: (p) => p.startsWith("/finance"),
  },
  {
    label: "Sales",
    to: "/sales/pipeline",
    section: "sales",
    match: (p) => p.startsWith("/sales"),
  },
  {
    label: "RFQs",
    to: "/rfqs",
    section: "rfqs",
    match: (p) => p.startsWith("/rfqs"),
  },
  {
    label: "Logistics",
    to: "/logistics",
    section: "logistics",
    match: (p) => p === "/logistics" || p.startsWith("/logistics/"),
  },
  { label: "Stock", to: "/stock", section: "stock", match: (p) => p.startsWith("/stock") },
  {
    label: "Reports",
    to: "/reports",
    section: "reports",
    match: (p) => p.startsWith("/reports"),
  },
  {
    label: "Employees",
    to: "/admin/employees",
    section: null,
    match: (p) => p.startsWith("/admin"),
  },
];

type WorkspaceDockProps = {
  /** When true, render tabs only (parent AppShell provides chrome wrapper). */
  embedded?: boolean;
};

export function WorkspaceDock({ embedded = false }: WorkspaceDockProps) {
  const location = useLocation();
  const canViewCrm = useCanView("crm");
  const canViewPms = useCanView("pms");
  const canViewSales = useCanView("sales");
  const canViewStock = useCanView("stock");
  const canViewReports = useCanView("reports");
  const { employeeRole } = useAuth();
  const [pendingResets, setPendingResets] = useState(0);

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
  }, [employeeRole, location.pathname]);

  if (location.pathname === "/") {
    return null;
  }

  const visibleItems = dockItems.filter((item) => {
    if (item.to === "/admin/employees") return employeeRole === "admin";
    if (item.section === null) return true;
    if (item.section === "crm") return canViewCrm;
    if (item.section === "pms") return canViewPms;
    if (item.section === "sales") return canViewSales;
    if (item.section === "rfqs") return canViewSales;
    if (item.section === "logistics") return canViewSales || canViewPms;
    if (item.section === "stock") return canViewStock;
    if (item.section === "reports") return canViewReports;
    return true;
  });

  const links = visibleItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === "/"}
            className={({ isActive }) =>
              isActive || item.match(location.pathname)
                ? "workspace-dock-link is-active"
                : "workspace-dock-link"
            }
          >
            {item.label}
            {item.to === "/admin/employees" && pendingResets > 0
              ? ` (${pendingResets})`
              : ""}
          </NavLink>
  ));

  if (embedded) {
    return (
      <nav className="workspace-dock workspace-dock--embedded" aria-label="Workspace navigation">
        <div className="workspace-dock-inner">{links}</div>
      </nav>
    );
  }

  return (
    <nav className="workspace-dock" aria-label="Workspace navigation">
      <div className="workspace-dock-inner">{links}</div>
    </nav>
  );
}
