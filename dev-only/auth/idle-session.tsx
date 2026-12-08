"use client";

import { useEffect } from "react";

const ACTIVITY_INTERVAL_MS = 5_000;
const STATUS_RETRY_MS = 10_000;

export default function DevIdleSession() {
  useEffect(() => {
    const controller = new AbortController();
    let statusTimer: number | undefined;
    let activityTimer: number | undefined;
    let nextActivityAt = 0;

    function scheduleStatus(delay: number) {
      window.clearTimeout(statusTimer);
      statusTimer = window.setTimeout(() => void requestStatus("GET"), delay);
    }

    async function requestStatus(method: "GET" | "POST") {
      try {
        const response = await fetch("/api/dev/session", {
          method,
          headers: method === "POST" ? { "X-CUBE-Activity": "1" } : undefined,
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          controller.abort();
          window.clearTimeout(statusTimer);
          window.clearTimeout(activityTimer);
          window.location.replace("/?devLogin=session-expired");
          return;
        }
        if (!response.ok) throw new Error("Session status unavailable");
        const { remainingMs } = await response.json();
        if (controller.signal.aborted) return;
        if (typeof remainingMs !== "number" || !Number.isFinite(remainingMs) || remainingMs <= 0) {
          throw new Error("Invalid session deadline");
        }
        scheduleStatus(remainingMs);
      } catch {
        if (!controller.signal.aborted) scheduleStatus(STATUS_RETRY_MS);
      }
    }

    function recordActivity() {
      activityTimer = undefined;
      if (document.visibilityState !== "visible" || controller.signal.aborted) return;
      nextActivityAt = performance.now() + ACTIVITY_INTERVAL_MS;
      void requestStatus("POST");
    }

    function onActivity(event: Event) {
      if (!event.isTrusted || (event instanceof KeyboardEvent && event.repeat)) return;
      if (document.visibilityState !== "visible" || controller.signal.aborted || activityTimer !== undefined) return;

      const delay = nextActivityAt - performance.now();
      if (delay <= 0) recordActivity();
      else activityTimer = window.setTimeout(recordActivity, delay);
    }

    function checkVisibleSession() {
      if (document.visibilityState === "visible" && !controller.signal.aborted) {
        void requestStatus("GET");
      }
    }

    const events = ["pointerdown", "keydown", "wheel", "input"];
    for (const event of events) document.addEventListener(event, onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", checkVisibleSession);
    window.addEventListener("pageshow", checkVisibleSession);
    void requestStatus("GET");

    return () => {
      controller.abort();
      window.clearTimeout(statusTimer);
      window.clearTimeout(activityTimer);
      for (const event of events) document.removeEventListener(event, onActivity, true);
      document.removeEventListener("visibilitychange", checkVisibleSession);
      window.removeEventListener("pageshow", checkVisibleSession);
    };
  }, []);

  return null;
}
