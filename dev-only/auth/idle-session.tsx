"use client";

import { useEffect } from "react";

const INTERVAL_MS = 5_000;
const PASSIVE_CHECK_MS = 60_000;
const RETRY_MS = 10_000;

export default function DevIdleSession() {

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let nextActivityAt = 0;
    let inFlight = false;
    let view: string | undefined;

    function schedule(delay: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void check(false), delay);
    }

    async function check(activity: boolean) {
      if (inFlight || controller.signal.aborted || (activity && !view)) return;
      inFlight = true;
      const started = performance.now();
      try {
        const response = await fetch("/api/dev/session", {
          method: activity ? "POST" : "GET",
          headers: activity ? { "X-CUBE-Session-View": view! } : undefined,
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 409) {
          controller.abort();
          window.clearTimeout(timer);
          window.location.replace("/?devLogin=session-expired");
          return;
        }
        if (!response.ok) throw new Error("Session status unavailable.");
        const status = await response.json();
        if (controller.signal.aborted) return;
        if (typeof status.view !== "string" || !Number.isFinite(status.remainingMs)) throw new Error("Invalid session status.");
        if (view && view !== status.view) {
          controller.abort();
          window.clearTimeout(timer);
          window.location.replace("/?devLogin=session-expired");
          return;
        }
        view = status.view;
        schedule(Math.min(PASSIVE_CHECK_MS, Math.max(0, status.remainingMs - (performance.now() - started))));
      } catch {
        if (!controller.signal.aborted) schedule(RETRY_MS);
      } finally {
        inFlight = false;
      }
    }

    function onActivity(event: Event) {
      if (!event.isTrusted || (event instanceof KeyboardEvent && event.repeat) ||
          document.visibilityState !== "visible" || !view || inFlight || performance.now() < nextActivityAt) return;
      nextActivityAt = performance.now() + INTERVAL_MS;
      void check(true);
    }

    function verifyVisibleSession() {
      if (document.visibilityState === "visible") void check(false);
    }

    const events = ["pointerdown", "keydown", "wheel", "input"];
    for (const event of events) document.addEventListener(event, onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", verifyVisibleSession);
    window.addEventListener("pageshow", verifyVisibleSession);
    void check(false);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
      for (const event of events) document.removeEventListener(event, onActivity, true);
      document.removeEventListener("visibilitychange", verifyVisibleSession);
      window.removeEventListener("pageshow", verifyVisibleSession);
    };
  }, []);

  return null;
}
