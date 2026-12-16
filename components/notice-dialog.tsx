"use client";

import { ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { NOTICE_CONTENT, NOTICE_FIELD, NOTICE_VERSION } from "@/lib/notice-and-consent";

type NoticeDialogProps = {
  status?: string;
  acceptAction: (formData: FormData) => Promise<void>;
  declineAction: (formData: FormData) => Promise<void>;
};

export default function NoticeDialog({ status, acceptAction, declineAction }: NoticeDialogProps) {
  const [acknowledged, setAcknowledged] = useState(false);
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="cube-notice-overlay">
      <section
        ref={dialogRef}
        className="cube-login-card cube-notice-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cube-notice-title"
        tabIndex={-1}
      >
        <header className="cube-login-card-header cube-notice-header">
          <div className="cube-login-logo" aria-hidden="true"><ShieldCheck size={22} /></div>
          <p className="cube-login-eyebrow">U.S. Government Information System</p>
          <h1 id="cube-notice-title">U.S. Government Notice and Consent</h1>
          <p className="cube-login-description">Read the complete notice and acknowledge the conditions before continuing to sign-in.</p>
        </header>
        <div className="cube-notice-body">
          <div className="cube-notice-text">
            <p>{NOTICE_CONTENT.introduction}</p>
            <p>{NOTICE_CONTENT.consent}</p>
            {NOTICE_CONTENT.conditions.map((condition) => <p key={condition}>{condition}</p>)}
          </div>
          {status === "notice-required" && (
            <p role="alert">Acknowledge the notice to continue to sign in.</p>
          )}
          {status === "notice-declined" && (
            <p role="status">You declined the notice. You are signed out.</p>
          )}
          {status === "signed-out" && (
            <p role="status">You have successfully signed out.</p>
          )}
          {status === "session-expired" && (
            <p role="status">Your session has ended. Sign in again to continue.</p>
          )}
          <form action={acceptAction} className="cube-notice-form">
            <label className="cube-notice-acknowledgment">
              <input
                className="cube-checkbox"
                type="checkbox"
                name={NOTICE_FIELD}
                value={NOTICE_VERSION}
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.currentTarget.checked)}
                required
              />
              <span>I acknowledge that I have read and consent to the U.S. Government Notice and Consent conditions above.</span>
            </label>
            <div className="cube-notice-actions">
              <button type="submit" className="cube-login-button" disabled={!acknowledged}>
                Acknowledge &amp; Continue to Sign-In
              </button>
              <button
                type="submit"
                className="cube-notice-decline"
                formAction={declineAction}
                formNoValidate
                onClick={() => setAcknowledged(false)}
              >
                Decline
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}
