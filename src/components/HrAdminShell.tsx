"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  BriefcaseBusiness, ChevronDown, CircleUserRound,
  FileText, FolderLock, Gauge, Landmark, LayoutDashboard,
  LogOut, Menu, ScrollText, Settings, UserRoundPlus, Users, X,
} from "lucide-react";
import { hrLogoutAction } from "@/app/hr/actions";
import { HrSessionRotation } from "./HrSessionRotation";
import { HrNotificationCenter, type NotificationItem } from "./HrNotificationCenter";

type Item = { label: string; href: string; icon: React.ComponentType<{ className?: string }> };
const groups: Array<{ label?: string; items: Item[] }> = [
  { items: [{ label: "Dashboard", href: "/hr/admin/dashboard", icon: LayoutDashboard }] },
  { label: "CORE MANAGEMENT", items: [
    { label: "Users", href: "/hr/admin/users", icon: CircleUserRound },
    { label: "Organization", href: "/hr/admin/organization", icon: Landmark },
  ]},
  { label: "PEOPLE & WORKFORCE", items: [
    { label: "Employees", href: "/hr/admin/employees", icon: Users },
    { label: "Hiring Teams", href: "/hr/admin/hiring-teams", icon: Users },
    { label: "Vacancies", href: "/hr/admin/vacancies", icon: BriefcaseBusiness },
    { label: "Recruitment & Pre-hire", href: "/hr/recruitment", icon: UserRoundPlus },
  ]},
  { label: "OPERATIONS", items: [
    { label: "Documents", href: "/hr/admin/documents", icon: FileText },
  ]},
  { label: "INTELLIGENCE", items: [
    { label: "Reports", href: "/hr/admin/reports", icon: Gauge },
    { label: "Audit", href: "/hr/admin/audit", icon: ScrollText },
  ]},
  { label: "SYSTEM", items: [
    { label: "Settings", href: "/hr/admin/settings", icon: Settings },
    { label: "Security", href: "/hr/security", icon: FolderLock },
  ]},
];

function Brand({ workspaceHref }: { workspaceHref: string }) {
  return <Link href={workspaceHref} className="hr-brand" aria-label="Zentric Analytics HRMS workspace"><span className="hr-brand-mark">Z</span><span><strong>ZENTRIC</strong><small>ANALYTICS HRMS</small></span></Link>;
}

export function HrAdminShell({ workspaceHref = "/hr", email, role, organization, unread, notifications, allowedLinks, children }: { workspaceHref?: string; email: string; role: string; organization: string; unread: number; notifications: NotificationItem[]; allowedLinks: string[]; children: React.ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);
  function closeMenu() {
    setOpen(false);
    openButton.current?.focus();
  }
  const initials = email.split("@")[0].split(/[._-]/).slice(0, 2).map(part => part[0]?.toUpperCase()).join("") || "AD";
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`) ||
    (href === "/hr/recruitment" && pathname.startsWith("/hr/admin/handovers/"));
  const currentLabel = groups.flatMap(group => group.items).find(item => isActive(item.href))?.label ?? "Administration";
  return <div className="hr-admin-shell"><HrSessionRotation />
    <button ref={openButton} className="hr-mobile-menu" onClick={() => setOpen(true)} aria-controls="hr-sidebar" aria-expanded={open} aria-label="Open navigation"><Menu /></button>
    {open && <button className="hr-sidebar-scrim" onClick={closeMenu} aria-label="Close navigation" />}
    <aside id="hr-sidebar" className={`hr-sidebar ${open ? "is-open" : ""}`} onKeyDown={event => {
      if (open && event.key === "Escape") closeMenu();
    }}>
      <div className="hr-sidebar-brand"><Brand workspaceHref={workspaceHref} /><button ref={closeButton} onClick={closeMenu} aria-label="Close navigation"><X /></button></div>
      <nav aria-label="HR administration navigation" className="hr-sidebar-nav">{groups.map((group, index) => { const items = group.items.filter(item => allowedLinks.includes(item.href)); return items.length ? <div className="hr-nav-group" key={group.label ?? index}>{group.label && <p>{group.label}</p>}{items.map(item => { const active = isActive(item.href); const Icon = item.icon; return <Link aria-current={active ? "page" : undefined} className={active ? "active" : ""} href={item.href} key={item.href} onClick={() => setOpen(false)}><Icon className="hr-nav-icon" />{item.label}</Link>; })}</div> : null; })}</nav>
      <div className="hr-account"><span>{initials}</span><div><strong title={email}>{email}</strong><small>{role.replaceAll("_", " ").toLowerCase()}</small></div><form action={hrLogoutAction}><button type="submit" aria-label="Sign out" title="Sign out"><LogOut /></button></form></div>
    </aside>
    <div className="hr-admin-stage">
      <header className="hr-topbar"><p className="hr-breadcrumb"><Link href={workspaceHref}>Workspace</Link><span>›</span>{currentLabel}</p><div className="hr-topbar-actions"><div className="hr-org"><Landmark /><span>{organization}</span><ChevronDown /></div><HrNotificationCenter unread={unread} notifications={notifications}/><div className="hr-avatar" aria-label={`Signed in as ${email}`}>{initials}</div></div></header>
      <main className="hr-admin-main">{children}</main>
    </div>
  </div>;
}
