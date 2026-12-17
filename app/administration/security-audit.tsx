"use client";

import { Activity, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { ADMINISTRATOR, CUSTOMER, CUSTOMER_PERMISSIONS, POWER_USER, READ_ONLY, type CustomerPermission } from "@/lib/cube-permissions";

export type AuditEvent = {
  id: string;
  event: string;
  timestamp: string;
  actor?: string;
  target?: string;
  outcome?: string;
  reason?: string;
  before?: unknown;
  after?: unknown;
};

const labels: Record<string, string> = {
  "create-user": "User added", "save-user": "User updated", "remove-user": "User deleted",
  "restore-user": "User restored", "assign-user": "User access changed", "save-role": "Role saved",
  "save-set": "Permission set saved", "release-bill": "Bill released", sign_in: "Signed in",
  sign_in_failed: "Sign-in denied", logout: "Signed out", idle_timeout: "Session timed out", absolute_timeout: "Maximum session duration reached",
  "bootstrap-admin": "First Administrator assigned", "terminate-session": "Session terminated by Administrator",
};

const reasons: Record<string, string> = {
  invalid_request: "Required sign-in information was missing or invalid.",
  credentials_rejected: "Credentials were rejected.",
  rate_limited: "Too many sign-in attempts.",
  account_locked: "Sign-in temporarily blocked by the account attempt limit or another pending sign-in.",
  notice_required: "Notice and consent had not been acknowledged.",
  session_unavailable: "CUBE couldn't start the session.",
  no_cube_access: "The account did not have CUBE access.",
};

const deniedLabels: Record<string, string> = {
  "remove-user": "User deletion blocked", "save-user": "User update blocked", "assign-user": "Access change blocked",
};

function caption(value: string) {
  const words = value.replaceAll(/[_-]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function identity(value: string) {
  return value.replace(/^dev:/, "");
}

function roleLabel(value: string) {
  if (value === ADMINISTRATOR) return "Administrator";
  if (value === POWER_USER) return "Power User";
  if (value === READ_ONLY) return "Read Only";
  if (value === CUSTOMER) return "Customer";
  return value ? "Custom role (" + value + ")" : "No role assigned";
}

function snapshot(value: unknown, customers: { id: string; name: string }[]) {
  if (!value || typeof value !== "object") return {};
  const row = value as Record<string, unknown>;
  const fields: Record<string, string> = {};
  if (typeof row.name === "string") fields.Name = row.name;
  if (typeof row.roleId === "string") fields.Role = roleLabel(row.roleId);
  if (typeof row.enabled === "boolean") fields.Access = row.enabled ? "Enabled" : "Disabled";
  if (row.removed === true) fields.Access = "Deleted";
  if (Array.isArray(row.customerIds)) {
    fields["Billing accounts"] = row.customerIds.map(id => customers.find(customer => customer.id === id)?.name ?? String(id)).join(", ") || "None";
  }
  if (Array.isArray(row.permissions)) {
    fields.Permissions = row.permissions.map(id => Object.hasOwn(CUSTOMER_PERMISSIONS, id)
      ? CUSTOMER_PERMISSIONS[id as CustomerPermission] : String(id)).join(", ") || "None";
  }
  if (typeof row.versionNumber === "number") fields["Bill version"] = String(row.versionNumber);
  return fields;
}

function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export default function SecurityAudit({ events, customers }: { events: AuditEvent[]; customers: { id: string; name: string }[] }) {
  const [search, setSearch] = useState("");
  const [eventType, setEventType] = useState("");
  const [outcome, setOutcome] = useState("");
  const [from, setFrom] = useState("");
  const [through, setThrough] = useState("");
  const types = [...new Set(events.map(event => event.event))].sort((a, b) => (labels[a] ?? a).localeCompare(labels[b] ?? b));
  const outcomes = [...new Set(events.flatMap(event => event.outcome ? [event.outcome] : []))].sort();
  const query = search.trim().toLowerCase();
  const visible = events.filter(event => {
    const day = dateKey(new Date(event.timestamp));
    return (!eventType || eventType === event.event) && (!outcome || outcome === event.outcome)
      && (!from || day >= from) && (!through || day <= through)
      && [event.actor, event.target].some(user => (user ?? "").toLowerCase().includes(query));
  });

  return <section className="admin-panel">
    <header className="admin-panel-head"><div><h2>Security Audit</h2>
      <p>Showing {visible.length} of the {events.length} most recent events loaded. Times are local.</p>
    </div></header>
    <div className="admin-audit-filters">
      <label className="admin-field">User or target
        <span className="admin-search admin-audit-search"><Search size={17} aria-hidden="true" />
          <input type="search" placeholder="Search email or account ID" value={search} onChange={e => setSearch(e.target.value)} />
        </span>
      </label>
      <label className="admin-field">Event
        <select className="admin-control" value={eventType} onChange={e => setEventType(e.target.value)}>
          <option value="">All events</option>
          {types.map(type => <option key={type} value={type}>{labels[type] ?? caption(type)}</option>)}
        </select>
      </label>
      <label className="admin-field">Outcome
        <select className="admin-control" value={outcome} onChange={e => setOutcome(e.target.value)}>
          <option value="">All outcomes</option>
          {outcomes.map(value => <option key={value} value={value}>{caption(value)}</option>)}
        </select>
      </label>
      <label className="admin-field">From<input className="admin-control" type="date" value={from} max={through || undefined} onChange={e => setFrom(e.target.value)} /></label>
      <label className="admin-field">Through<input className="admin-control" type="date" value={through} min={from || undefined} onChange={e => setThrough(e.target.value)} /></label>
    </div>
    <div className="admin-audit-list">
      {!visible.length && <p className="admin-empty-copy">{events.length ? "No events match these filters." : "No security events to display yet."}</p>}
      {visible.map(event => {
        const title = (event.outcome === "denied" ? deniedLabels[event.event] : undefined) ?? labels[event.event] ?? caption(event.event);
        const actor = event.actor ? identity(event.actor) : event.event === "sign_in_failed" ? "Unverified sign-in" : "Actor unavailable";
        const target = event.target && (event.event === "release-bill" ? "Billing period " + event.target : identity(event.target));
        const reason = event.reason && (event.event === "sign_in_failed" ? reasons[event.reason] ?? caption(event.reason) : event.reason);
        const before = snapshot(event.before, customers);
        const after = snapshot(event.after, customers);
        const changes = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(field => before[field] !== after[field]);
        const passwordChanged = (event.after as { passwordChanged?: boolean } | null)?.passwordChanged === true;
        const roleChange = before.Role && after.Role && before.Role !== after.Role ? before.Role + " → " + after.Role : undefined;
        const accessChange = before.Access && after.Access && before.Access !== after.Access ? "Access " + after.Access.toLowerCase() : undefined;
        return <details key={event.id} className="admin-audit-event">
          <summary>
            <span className="admin-avatar"><Activity size={18} aria-hidden="true" /></span>
            <span className="admin-person">
              <strong>{title}{target && " · " + target}</strong>
              <span>{[actor, event.outcome === "denied" ? reason : roleChange ?? accessChange].filter(Boolean).join(" · ")}</span>
            </span>
            <time dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleString()}</time>
            {event.outcome && <span className={"admin-badge" + (event.outcome === "success" ? " admin-badge-active" : event.outcome === "denied" ? " admin-badge-denied" : "")}>{caption(event.outcome)}</span>}
            <ChevronRight size={17} className="admin-row-arrow" aria-hidden="true" />
          </summary>
          <dl>
            {reason && <div><dt>Reason</dt><dd>{reason}</dd></div>}
            {changes.map(field => <div key={field}><dt>{field}</dt>
              <dd>{before[field] !== undefined && after[field] !== undefined ? before[field] + " → " + after[field] : after[field] ?? (before[field] + " (previous value)")}</dd>
            </div>)}
            {passwordChanged && <div><dt>Password</dt><dd>{event.event === "create-user" ? "Set" : "Changed"}</dd></div>}
            <div><dt>Event ID</dt><dd>{event.id}</dd></div>
          </dl>
        </details>;
      })}
    </div>
  </section>;
}
