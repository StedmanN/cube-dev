"use client";

import { Check, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type ActiveSession = {
  userId: string;
  username: string;
  name: string;
  roleId: string;
  signedInAt: number;
  lastActivityAt: number;
  expiresAt: number;
  actionRef: string;
  current: boolean;
};

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m ${seconds % 60}s`;
}

export default function ActiveSessions({ roleLabel, onTerminated, onRefreshAudit }: { roleLabel: (id: string) => string; onTerminated: () => void; onRefreshAudit: () => Promise<void> }) {
  const [sessions, setSessions] = useState<ActiveSession[] | null>(null);
  const [now, setNow] = useState(Date.now);
  const [offset, setOffset] = useState(0);
  const [updated, setUpdated] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState("");
  const requestRef = useRef<AbortController | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [target, setTarget] = useState<ActiveSession | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  const loadSessions = useCallback(async (force = false) => {
      if (requestRef.current && !force) return false;
      requestRef.current?.abort();
      const request = new AbortController();
      requestRef.current = request;
      try {
        const response = await fetch("/api/administration/sessions", { cache: "no-store", signal: request.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Active sessions are unavailable.");
        if (request.signal.aborted) return false;
        const received = Date.now();
        setSessions(result.sessions);
        setOffset(result.serverTime - received);
        setUpdated(result.serverTime);
        setNow(received);
        setLoadError("");
        return true;
      } catch (error) {
        if (request.signal.aborted) return false;
        setSessions(null);
        setLoadError(error instanceof Error ? error.message : "Active sessions are unavailable.");
        return false;
      } finally {
        if (requestRef.current === request) requestRef.current = null;
      }
  }, []);

  useEffect(() => {
    void loadSessions();
    const timer = window.setInterval(() => void loadSessions(), 15_000);
    return () => { window.clearInterval(timer); requestRef.current?.abort(); requestRef.current = null; };
  }, [loadSessions]);

  async function refreshAll() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshMessage("");
    try {
      const [sessions, audit] = await Promise.allSettled([loadSessions(true), onRefreshAudit()]);
      if (sessions.status === "fulfilled" && sessions.value && audit.status === "fulfilled") {
        setRefreshMessage("Sessions and audit history refreshed.");
      } else {
        setRefreshMessage("Refresh incomplete. Please try again.");
      }
    } finally { setRefreshing(false); }
  }

  const serverNow = now + offset;
  const visible = (sessions ?? []).filter(session => session.expiresAt > serverNow);
  const targetStillActive = visible.some(session => session.actionRef === target?.actionRef);

  async function terminate() {
    if (!target || busy || !reason.trim() || !targetStillActive) return;
    setBusy(true);
    setActionError("");
    setMessage("");
    try {
      const response = await fetch("/api/administration/sessions", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: target.userId, actionRef: target.actionRef, reason }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The session could not be terminated.");
      setSessions(previous => previous?.filter(session => session.actionRef !== target.actionRef) ?? null);
      setMessage(`Session ended for ${target.name}.`);
      setTarget(null);
      setReason("");
      onTerminated();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The session could not be terminated.");
    } finally {
      void loadSessions(true);
      setBusy(false);
    }
  }

  return <section className="admin-panel admin-sessions-panel">
    <header className="admin-panel-head">
      <div><h2>Active Sessions {sessions && <span className="admin-count">{visible.length}</span>}</h2>
        <p>{sessions ? `Updated ${new Date(updated).toLocaleTimeString()} · Refreshes every 15 seconds` : "Current signed-in users"}</p>
        {refreshMessage && <p role="status" className="admin-session-refresh-status">{refreshMessage === "Sessions and audit history refreshed." && <Check size={14} aria-hidden="true" />}{refreshMessage}</p>}
      </div>
      <button className="admin-secondary admin-session-refresh" type="button" disabled={refreshing || busy} onClick={() => void refreshAll()} aria-busy={refreshing}><RefreshCw className={refreshing ? "admin-session-refreshing" : undefined} size={15} aria-hidden="true" /> {refreshing ? "Refreshing…" : "Refresh"}</button>
    </header>
    <div className="admin-sessions-body">
      {loadError && <p role="alert" className="admin-feedback admin-feedback-error">{loadError}</p>}
      {actionError && <p role="alert" className="admin-feedback admin-feedback-error">{actionError}</p>}
      {message && <p role="status" className="admin-feedback">{message}</p>}
      {!sessions && !loadError && <p className="admin-empty-copy">Loading active sessions…</p>}
      {sessions && !visible.length && <p className="admin-empty-copy">No active sessions.</p>}
      {visible.length > 0 && <div className="admin-session-table-wrap"><table className="admin-session-table">
        <thead><tr><th scope="col">User</th><th scope="col">Role</th><th scope="col">Signed in</th><th scope="col">Last activity</th><th scope="col">Duration</th><th scope="col">Expires in</th><th scope="col">Action</th></tr></thead>
        <tbody>{visible.map(session => <tr key={session.actionRef}>
          <td><strong>{session.name}</strong><small>{session.username}</small>{session.current && <span className="admin-badge admin-badge-active">Current session</span>}</td>
          <td>{roleLabel(session.roleId)}</td>
          <td>{new Date(session.signedInAt).toLocaleString()}</td>
          <td>{new Date(session.lastActivityAt).toLocaleString()}</td>
          <td>{duration(serverNow - session.signedInAt)}</td>
          <td>{duration(session.expiresAt - serverNow)}</td>
          <td>{session.current ? <span className="admin-note" title="Use the Sign Out option in your account menu to end your own session.">Your session</span> : <button type="button" className="admin-secondary admin-session-end" disabled={busy || refreshing} onClick={() => { setTarget(session); setReason(""); setActionError(""); setMessage(""); }}>Terminate</button>}</td>
        </tr>)}</tbody>
      </table></div>}
      {target && <form className="admin-session-confirm" onSubmit={event => { event.preventDefault(); void terminate(); }}>
        <strong>Terminate session for {target.name}?</strong>
        <p className="admin-note">The user will lose access immediately and must sign in again.</p>
        {!targetStillActive && <p role="status" className="admin-note">This session is no longer active. Select a current session instead.</p>}
        <label className="admin-field">Reason for termination<input className="admin-control" required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} disabled={busy} /></label>
        <div className="admin-session-confirm-actions"><button className="admin-secondary" type="button" disabled={busy} onClick={() => setTarget(null)}>Cancel</button><button className="admin-primary" type="submit" disabled={busy || !reason.trim() || !targetStillActive}>{busy ? "Terminating…" : "Terminate session"}</button></div>
      </form>}
      <p className="admin-note">Source IP is unavailable in the local Dev environment. Times are local.</p>
    </div>
  </section>;
}
