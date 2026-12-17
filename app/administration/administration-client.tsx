"use client";

import { Activity, ChevronDown, ChevronRight, Search, UserPlus, UserRound, Users, X } from "lucide-react";
import SecurityAudit, { type AuditEvent } from "./security-audit";
import ActiveSessions from "./active-sessions";
import { useCallback, useEffect, useState } from "react";
import { ADMINISTRATOR, CUSTOMER, POWER_USER, READ_ONLY, CUSTOMER_PERMISSIONS, type AccessAssignment, type CustomerPermission, type CustomerRole } from "@/lib/cube-permissions";

type User = {
  id: string;
  removed?: boolean;
  username: string;
  email: string;
  name: string;
  hasPassword: boolean;
  assignment: AccessAssignment | null;
};
type Data = { users: User[]; customers: { id: string; name: string }[]; roles: CustomerRole[] };
const tabs = ["Users & Access", "Security Audit"] as const;
const empty: Data = { users: [], customers: [], roles: [] };
const control = "admin-control";
const button = "admin-primary";
const label = (id: string, roles: CustomerRole[]) =>
  id === ADMINISTRATOR ? "Administrator" : id === POWER_USER ? "Power User" : id === READ_ONLY ? "Read Only" : id === CUSTOMER ? "Customer" : roles.find(role => role.id === id)?.name ?? "No role assigned";

function CustomerAccountPicker({ customers, selectedIds, onChange }: {
  customers: Data["customers"];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = customers.filter(customer =>
    customer.name.toLowerCase().includes(query) || customer.id.toLowerCase().includes(query),
  );

  return <div className="admin-customer-picker">
    {selectedIds.length > 0 && <ul className="admin-account-chips" aria-label="Selected billing accounts">
      {selectedIds.map(id => {
        const customer = customers.find(account => account.id === id);
        const name = customer ? customer.name + " (" + id + ")" : id + " (unavailable)";
        return <li key={id}>
          <span>{name}</span>
          <button type="button" aria-label={"Remove " + name} onClick={() => onChange(selectedIds.filter(accountId => accountId !== id))}>
            <X size={14} aria-hidden="true" />
          </button>
        </li>;
      })}
    </ul>}
    <details onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.preventDefault();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }}>
      <summary className="admin-control">
        <span>{selectedIds.length ? selectedIds.length + (selectedIds.length === 1 ? " account selected" : " accounts selected") : "Choose customer accounts"}</span>
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      <div className="admin-customer-options">
        <div className="admin-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" aria-label="Search customer accounts" placeholder="Search by customer name or account ID"
            value={search} onChange={event => setSearch(event.currentTarget.value)}
            onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
        </div>
        {selectedIds.length >= 50 && <p className="admin-note">You can link up to 50 accounts.</p>}
        <div className="admin-account-list">
          {matches.length === 0 && <p role="status" className="admin-note">{query ? "No matching customer accounts." : "No customer accounts available."}</p>}
          {matches.map(customer => {
            const checked = selectedIds.includes(customer.id);
            return <label className="admin-check" key={customer.id}>
              <input className="cube-checkbox" type="checkbox" checked={checked}
                disabled={!checked && selectedIds.length >= 50}
                onChange={event => onChange(event.currentTarget.checked ? [...selectedIds, customer.id] : selectedIds.filter(id => id !== customer.id))} />
              <span>{customer.name} <small>({customer.id})</small></span>
            </label>;
          })}
        </div>
      </div>
    </details>
  </div>;
}


export default function AdministrationClient() {
  const [tab, setTab] = useState<(typeof tabs)[number]>(tabs[0]);
  const [data, setData] = useState(empty);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [search, setSearch] = useState("");
  const [userId, setUserId] = useState("");
  const [roleId, setRoleId] = useState("");
  const [accounts, setAccounts] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [reason, setReason] = useState("");
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [permissions, setPermissions] = useState<CustomerPermission[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (audit: boolean) => {
    const response = await fetch("/api/administration" + (audit ? "?view=audit" : ""), { cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    if (audit) setEvents(result.events);
    else setData({ ...result, users: result.users.filter((user: User) => !user.removed) });
  }, []);

  useEffect(() => {
    setError("");
    void load(tab === "Security Audit").catch(error => setError(error.message));
  }, [tab, load]);

  function openEditor(user?: User) {
    const assignment = user?.assignment;
    const legacyRole = data.roles.find(role => role.id === assignment?.roleId);
    const linked = assignment?.customerIds ?? [];
    setAdding(!user);
    setUserId(user?.id ?? "");
    setEmail(user?.email ?? "");
    setPassword("");
    setRoleId(legacyRole ? CUSTOMER : assignment?.roleId ?? "");
    setAccounts(legacyRole?.customerId ? linked.filter(id => id === legacyRole.customerId) : linked);
    setPermissions(assignment?.permissions ?? legacyRole?.permissions ?? []);
    setEnabled(user ? assignment?.enabled === true : true);
    setConfirmRemove(false);
    setReason("");
    setError("");
    setMessage("");
  }

  async function save(body: object, success: string, onSaved?: (id: string) => void) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/administration", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setPassword("");
      onSaved?.(result.id);
      setMessage(success);
      await load(false);
    } catch (error) { setError(error instanceof Error ? error.message : "The change could not be saved."); }
    finally { setBusy(false); }
  }

  const selected = data.users.find(user => user.id === userId);
  const visibleUsers = data.users.filter(user => [user.name, user.email, user.username].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const tabIcons = [Users, Activity];
  const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const status = (user: User) => !user.hasPassword ? "Password required" : user.assignment?.enabled ? "Enabled" : user.assignment?.roleId ? "Disabled" : "No role assigned";

  return <>
    <nav aria-label="Administration sections" className="admin-tabs">
      {tabs.map((item, index) => {
        const Icon = tabIcons[index];
        return <button key={item} type="button" disabled={busy} aria-pressed={item === tab} onClick={() => { setTab(item); setMessage(""); }}>
          <Icon size={18} aria-hidden="true" /><span>{item}</span>
        </button>;
      })}
    </nav>
    {error && <p role="alert" className="admin-feedback admin-feedback-error">{error}</p>}
    {message && <p role="status" className="admin-feedback">{message}</p>}
    {tab === "Users & Access" && <div className="admin-columns">
      <section className="admin-panel">
        <header className="admin-panel-head">
          <div><h2>Users</h2><p>Add users and manage their CUBE access.</p></div>
          <button type="button" className="admin-primary admin-add-user" disabled={busy} onClick={() => openEditor()}>
            <UserPlus size={17} aria-hidden="true" /> Add user
          </button>
        </header>
        <div className="admin-search">
          <Search size={17} aria-hidden="true" />
          <input type="search" aria-label="Search users" placeholder="Search by name, email, or username" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="admin-user-list">
          {visibleUsers.length === 0 && <p className="admin-empty-copy">{search ? "No users match your search." : "No users to display yet."}</p>}
          {visibleUsers.map(user => <button key={user.id} type="button" disabled={busy} aria-pressed={user.id === userId} onClick={() => openEditor(user)} className="admin-user-row">
            <span className="admin-avatar" aria-hidden="true">{initials(user.name)}</span>
            <span className="admin-person"><strong>{user.name}</strong><span>{user.name !== (user.email || user.username) && <>{user.email || user.username} · </>}{label(user.assignment?.roleId ?? "", data.roles)}</span></span>
            <span className={status(user) === "Enabled" ? "admin-badge admin-badge-active" : "admin-badge"}>{status(user)}</span>
            <ChevronRight size={17} aria-hidden="true" className="admin-row-arrow" />
          </button>)}
        </div>
      </section>
      {(selected || adding) ? <form key={selected?.id ?? "new"} className="admin-panel admin-editor" onSubmit={e => {
        e.preventDefault();
        if (busy) return;
        if (confirmRemove) {
          void save({ action: "remove-user", userId, reason }, "User deleted.", () => {
            setData(current => ({ ...current, users: current.users.filter(user => user.id !== userId) }));
            setConfirmRemove(false);
            setUserId("");
            setReason("");
          });
          return;
        }
        void save({ action: "save-user", ...(adding ? {} : { userId }), email, password, roleId,
          enabled: !!roleId && enabled, customerIds: accounts, permissions, reason },
        adding ? "User added." : "User updated.", (id) => {
          setAdding(false);
          setUserId(id);
          setReason("");
        });
      }}>
        <header className="admin-panel-head">
          <div className="admin-identity">
            <span className="admin-avatar" aria-hidden="true">{adding ? <UserPlus size={20} /> : initials(selected?.name ?? "")}</span>
            <div><h2>{adding ? "Add user" : selected?.name}</h2><p>{adding ? "Set up identity, sign-in, and access." : selected?.name !== (selected?.email || selected?.username) ? selected?.email || selected?.username : null}</p></div>
          </div>
        </header>
        <fieldset className="admin-form-body admin-editor-fields" disabled={busy}>
          {confirmRemove ? <p role="alert" className="admin-note">Permanently delete {selected?.name}? Their sign-in and CUBE access will end. The security audit history will be retained.</p> : <>
            {adding && <label className="admin-field">Email address
              <input required type="email" maxLength={100} className={control} autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} />
              <span className="admin-note">This is the user’s Dev sign-in name.</span>
            </label>}
            <label className="admin-field">{adding ? "Dev password" : "New Dev password (optional)"}
              <input type="password" required={adding} minLength={12} maxLength={1024} autoComplete="new-password" className={control} value={password} onChange={e => setPassword(e.target.value)} />
              <span className="admin-note">{adding ? "Use at least 12 characters." : "Leave blank to keep the current password."}</span>
            </label>
            <label className="admin-field">Role
              <select value={roleId} className={control} onChange={e => {
                const role = e.target.value;
                setRoleId(role);
                if (role === CUSTOMER && !permissions.length) setPermissions(["bill.view"]);
              }}>
                <option value="">No role</option><option value={ADMINISTRATOR}>Administrator</option>
                <option value={POWER_USER}>Power User</option><option value={READ_ONLY}>Read Only</option><option value={CUSTOMER}>Customer</option>
              </select>
            </label>
            {roleId === ADMINISTRATOR && <p className="admin-note">Full access, including user management and Security Audit.</p>}
            {roleId === POWER_USER && <p className="admin-note">Day-to-day work, including saving and replacing bills, finalizing 3556, and releasing bills.</p>}
            {roleId === READ_ONLY && <p className="admin-note">View staff pages and reports without changing data or accessing Administration.</p>}
            {roleId === CUSTOMER && <>
              <fieldset className="admin-field">
                <legend>Customer accounts</legend>
                <CustomerAccountPicker key={userId} customers={data.customers} selectedIds={accounts} onChange={setAccounts} />
              </fieldset>
              <fieldset className="admin-field admin-permission-list">
                <legend>Billing permissions</legend>
                {Object.entries(CUSTOMER_PERMISSIONS).map(([permission, text]) => {
                  const key = permission as CustomerPermission;
                  return <label key={key} className="admin-check">
                    <input className="cube-checkbox" type="checkbox" checked={permissions.includes(key)} onChange={e =>
                      setPermissions(e.currentTarget.checked ? [...permissions, key] : permissions.filter(item => item !== key))} />
                    {text}
                  </label>;
                })}
              </fieldset>
            </>}
            {!!roleId && <label className="admin-check">
              <input className="cube-checkbox" type="checkbox" checked={enabled}
                onChange={e => setEnabled(e.currentTarget.checked)} />
              Account enabled
            </label>}
          </>}
          <label className="admin-field">Reason for change
            <textarea required maxLength={500} className={control} value={reason} onChange={e => setReason(e.target.value)} placeholder="Briefly explain why this access is changing" />
          </label>
        </fieldset>
        <footer className="admin-form-actions">
          {selected && !confirmRemove &&
            <button type="button" disabled={busy} className="admin-secondary admin-remove-user" onClick={() => setConfirmRemove(true)}>Delete user</button>}
          {(adding || confirmRemove) && <button type="button" disabled={busy} className="admin-secondary" onClick={() => {
            if (confirmRemove) setConfirmRemove(false);
            else setAdding(false);
          }}>Cancel</button>}
          <button type="submit" className={confirmRemove ? "admin-primary admin-confirm-remove" : "admin-primary"} disabled={busy}>
            {busy ? "Saving…" : confirmRemove ? "Confirm deletion" : adding ? "Add user" : "Save changes"}
          </button>
        </footer>
      </form> : <section className="admin-panel admin-empty">
        <span className="admin-empty-icon"><UserRound size={26} aria-hidden="true" /></span>
        <h2>Select a user</h2><p>Choose a user to edit their sign-in, role, and billing access.</p>
      </section>}
    </div>}
    {tab === "Security Audit" && <>
      <ActiveSessions roleLabel={id => label(id, data.roles)} onTerminated={() => void load(true).catch(error => setError(error.message))} onRefreshAudit={async () => { setError(""); await load(true); }} />
      <SecurityAudit events={events} customers={data.customers} />
    </>}
  </>;
}
