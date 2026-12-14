"use client";

import { ShieldAlert } from "lucide-react";
import { useEffect, useRef } from "react";

export default function AccessDeniedDialog() {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby="cube-access-denied-title" aria-describedby="cube-access-denied-message"
      className="cube-login-card cube-access-denied" onClose={() => window.location.replace("/")}>
      <header className="cube-login-card-header cube-notice-header">
        <div className="cube-login-logo" aria-hidden="true"><ShieldAlert size={24} /></div>
        <h1 id="cube-access-denied-title">You don’t have access to CUBE</h1>
        <p className="cube-login-description" id="cube-access-denied-message">
          Contact your CUBE Administrator to request access.
        </p>
      </header>
      <form method="dialog" className="cube-notice-body">
        <button type="submit" className="cube-login-button">Back to sign-in</button>
      </form>
    </dialog>
  );
}
