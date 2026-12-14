"use client";

import { useEffect, useState } from "react";

type Version = { versionId: string; versionNumber: number };
type Status = { current: Version | null; released: Version | null };

export default function BillRelease({ period, reviewedVersion }: { period: number; reviewedVersion: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/billing/release?period=${period}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) setStatus(result);
      }).catch(() => {
        if (!controller.signal.aborted) { setError(true); setMessage("Release status could not be loaded."); }
      });
    return () => controller.abort();
  }, [period, reviewedVersion]);

  async function release() {
    setBusy(true);
    setMessage("");
    setError(false);
    try {
      const response = await fetch("/api/billing/release", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period, versionId: reviewedVersion }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setStatus(previous => previous ? { ...previous, released: result.released } : previous);
      setMessage("Released to linked customer accounts.");
    } catch (error) {
      setError(true);
      setMessage(error instanceof Error ? error.message : "Unable to release this bill.");
    } finally { setBusy(false); }
  }

  const canRelease = status?.current?.versionId === reviewedVersion && status.released?.versionId !== reviewedVersion;
  return <section className="rcbl-preview-alert">
    <strong>Customer bill release</strong>
    <p>{status?.released ? `Customers see version ${status.released.versionNumber}.` :
      status ? "No bill has been released to customers." : "Checking release status…"}</p>
    {canRelease && <><p>Version {status.current?.versionNumber} is awaiting review. Release it after checking the saved bill.</p>
      <button className="billing-save-button" type="button" disabled={busy} onClick={() => void release()}>
        {busy ? "Releasing…" : "Mark Complete & Release"}
      </button></>}
    {status?.current && status.current.versionId !== reviewedVersion && <p>Open the current saved bill to review and release it.</p>}
    {message && <p role={error ? "alert" : "status"}>{message}</p>}
  </section>;
}
