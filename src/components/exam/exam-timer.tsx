"use client";

import * as React from "react";
import { Clock } from "lucide-react";
import { cn, formatDurationSeconds } from "@/lib/utils";

/**
 * Isolated Server-Authoritative Examination Timer (Section 9).
 * Owns its own 1-second interval state so the parent CBT interface, KaTeX math,
 * and 75-question palette NEVER re-render on timer ticks.
 */
export const ExamTimer = React.memo(function ExamTimer({
  expiresAtIso,
  serverNowIso,
  initialRemainingSeconds,
  onWarning,
  onExpire,
}: {
  expiresAtIso: string;
  serverNowIso: string;
  initialRemainingSeconds: number;
  onWarning: (message: string) => void;
  onExpire: () => void;
}) {
  const [remainingSeconds, setRemainingSeconds] = React.useState(
    initialRemainingSeconds
  );
  const offsetMsRef = React.useRef(0);
  const shownWarningsRef = React.useRef<Set<number>>(new Set());
  const expiredFiredRef = React.useRef(false);
  const onWarningRef = React.useRef(onWarning);
  const onExpireRef = React.useRef(onExpire);

  React.useEffect(() => {
    onWarningRef.current = onWarning;
    onExpireRef.current = onExpire;
  }, [onWarning, onExpire]);

  React.useEffect(() => {
    offsetMsRef.current = new Date(serverNowIso).getTime() - Date.now();
  }, [serverNowIso]);

  React.useEffect(() => {
    const expiresAtMs = new Date(expiresAtIso).getTime();

    const tick = () => {
      const authoritativeNow = Date.now() + offsetMsRef.current;
      const rem = Math.max(0, Math.floor((expiresAtMs - authoritativeNow) / 1000));
      setRemainingSeconds(rem);

      for (const mins of [30, 15, 5, 1]) {
        const threshold = mins * 60;
        if (
          rem <= threshold &&
          rem > threshold - 4 &&
          !shownWarningsRef.current.has(mins)
        ) {
          shownWarningsRef.current.add(mins);
          onWarningRef.current(
            `${mins} minute${mins === 1 ? "" : "s"} remaining. Responses auto-submit at 00:00.`
          );
        }
      }

      if (rem <= 0 && !expiredFiredRef.current) {
        expiredFiredRef.current = true;
        onExpireRef.current();
      }
    };

    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAtIso]);

  return (
    <div
      data-testid="exam-timer"
      className={cn(
        "px-3 py-1.5 rounded-lg border font-mono text-sm font-semibold tabular-nums flex items-center gap-1.5",
        remainingSeconds <= 300
          ? "border-error bg-error/15 text-error"
          : remainingSeconds <= 900
          ? "border-warning bg-warning/15 text-warning"
          : "border-border bg-elevated text-foreground"
      )}
    >
      <Clock className="h-3.5 w-3.5" />
      {formatDurationSeconds(remainingSeconds)}
    </div>
  );
});
