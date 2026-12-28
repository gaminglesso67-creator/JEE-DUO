"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eraser,
  FileText,
  Flag,
  LayoutGrid,
  Send,
  Users,
  Wifi,
  WifiOff,
  X,
  ZoomIn,
} from "lucide-react";
import { Badge, Button, Input } from "@/components/ui/primitives";
import { MathText } from "@/components/ui/math-text";
import { ExamTimer } from "@/components/exam/exam-timer";
import {
  clearAttemptLocalCache,
  loadCurrentQuestionLocal,
  loadScopedQueuedResponses,
  markResponsesSyncedLocal,
  saveCurrentQuestionLocal,
  saveQueuedResponseLocal,
} from "@/lib/offline/response-queue";
import { useRealtimeChannel } from "@/lib/realtime/use-realtime";
import { cn } from "@/lib/utils";

// Route-level code splitting: load PDF.js viewer strictly on-demand when Original PDF mode is active
const PdfPageViewer = dynamic(
  () => import("@/components/pdf/pdf-viewer").then((m) => m.PdfPageViewer),
  {
    ssr: false,
    loading: () => (
      <div className="h-full flex items-center justify-center text-xs text-secondary border border-border rounded-xl bg-surface">
        Loading PDF viewer...
      </div>
    ),
  }
);
import type {
  AuthenticatedUser,
  ExamQuestionClient,
  ResponseStatus,
  SanitizedPartnerProgress,
} from "@/lib/types";

interface InitialSessionData {
  attempt: {
    id: string;
    test_version_id: string;
    room_id: string | null;
    attempt_number: number;
    attempt_type: string;
    exam_mode: "independent" | "shared_room";
    presentation_mode: "structured" | "original_pdf";
    can_switch_pdf_mode: boolean;
    status: string;
    current_question_id: string | null;
    allowed_duration_seconds: number;
    start_at: string;
    expires_at: string;
    server_now: string;
    remaining_seconds: number;
    maximum_marks: number;
    test_title: string;
    version_number: number;
  };
  pdf_signed_url: string | null;
  pdf_page_count: number | null;
  questions: ExamQuestionClient[];
  responses: Array<{
    question_id: string;
    selected_answer: string | null;
    response_status: ResponseStatus;
    revision_number: number;
  }>;
  partner_progress: SanitizedPartnerProgress | null;
}

type SyncIndicator =
  | "all_saved"
  | "saving"
  | "offline_pending"
  | "reconnecting"
  | "save_failed";

interface LocalResponseEntry {
  selected_answer: string | null;
  response_status: ResponseStatus;
  revision_number: number;
  synced: boolean;
}

export function CbtExamInterface({
  user,
  initialSession,
}: {
  user: AuthenticatedUser;
  initialSession: InitialSessionData;
}) {
  const router = useRouter();
  const { attempt, questions } = initialSession;

  const [timeWarningBanner, setTimeWarningBanner] = React.useState<
    string | null
  >(null);
  const [authoritativeServerNow, setAuthoritativeServerNow] =
    React.useState<string>(attempt.server_now);

  // Initialize local response map from server
  const [responseMap, setResponseMap] = React.useState<
    Record<string, LocalResponseEntry>
  >(() => {
    const init: Record<string, LocalResponseEntry> = {};
    for (const q of questions) {
      init[q.id] = {
        selected_answer: null,
        response_status: "not_visited",
        revision_number: 0,
        synced: true,
      };
    }
    for (const r of initialSession.responses) {
      init[r.question_id] = {
        selected_answer: r.selected_answer,
        response_status: r.response_status,
        revision_number: r.revision_number,
        synced: true,
      };
    }
    // Mark first opened question as visited ('not_answered') if currently 'not_visited'
    const firstId = attempt.current_question_id ?? questions[0]?.id;
    if (firstId && init[firstId]?.response_status === "not_visited") {
      init[firstId] = {
        ...init[firstId],
        response_status: "not_answered",
        revision_number: 1,
        synced: false,
      };
    }
    return init;
  });

  const [currentQuestionId, setCurrentQuestionId] = React.useState<string>(
    attempt.current_question_id ?? questions[0]?.id ?? ""
  );
  const [viewMode, setViewMode] = React.useState<"structured" | "original_pdf">(
    attempt.presentation_mode
  );
  const [zoomLevel, setZoomLevel] = React.useState<100 | 115 | 130>(100);
  const [mobilePaletteOpen, setMobilePaletteOpen] = React.useState(false);
  const [submitModalOpen, setSubmitModalOpen] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [syncIndicator, setSyncIndicator] =
    React.useState<SyncIndicator>("all_saved");
  const [partnerProgress, setPartnerProgress] =
    React.useState<SanitizedPartnerProgress | null>(
      initialSession.partner_progress
    );

  // Active question-view timing & tab-switch integrity refs (initialized in effect so render stays pure)
  const browserSessionIdRef = React.useRef<string>("sess-init");
  const questionViewStartedAtRef = React.useRef<number>(0);
  React.useEffect(() => {
    browserSessionIdRef.current = `sess-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
    questionViewStartedAtRef.current = Date.now();
  }, []);
  const pendingTimeEventsRef = React.useRef<
    Array<{ question_id: string; started_at: string; ended_at: string }>
  >([]);
  const hiddenStartedAtRef = React.useRef<number | null>(null);
  const autoSubmittedRef = React.useRef<boolean>(false);

  const currentIndex = React.useMemo(() => {
    const idx = questions.findIndex((q) => q.id === currentQuestionId);
    return idx >= 0 ? idx : 0;
  }, [questions, currentQuestionId]);

  const activeQuestion = questions[currentIndex] ?? questions[0];
  const activeResponse = activeQuestion
    ? responseMap[activeQuestion.id]
    : undefined;

  // Subjects list for top subject tabs
  const distinctSubjects = React.useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; firstQuestionId: string }
    >();
    for (const q of questions) {
      if (!map.has(q.subject_id)) {
        map.set(q.subject_id, {
          id: q.subject_id,
          name: q.subject_name,
          firstQuestionId: q.id,
        });
      }
    }
    return Array.from(map.values());
  }, [questions]);

  // Recover any higher-revision unsynced IndexedDB items on mount
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const cached = await loadScopedQueuedResponses(user.id, attempt.id);
      const cachedQuestionId = await loadCurrentQuestionLocal(
        user.id,
        attempt.id
      );
      if (cancelled) return;

      if (
        cachedQuestionId &&
        questions.some((q) => q.id === cachedQuestionId)
      ) {
        setCurrentQuestionId(cachedQuestionId);
      }

      if (cached.length > 0) {
        setResponseMap((prev) => {
          const next = { ...prev };
          for (const item of cached) {
            const cur = next[item.question_id];
            if (!cur || item.revision_number > cur.revision_number) {
              next[item.question_id] = {
                selected_answer: item.selected_answer,
                response_status: item.response_status,
                revision_number: item.revision_number,
                synced: item.synced,
              };
            }
          }
          return next;
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user.id, attempt.id, questions]);

  // Synchronize unsynced responses to server
  const flushSyncQueue = React.useCallback(
    async (
      latestMap: Record<string, LocalResponseEntry>,
      activeQId: string
    ) => {
      const unsynced = Object.entries(latestMap)
        .filter(([, entry]) => !entry.synced && entry.revision_number > 0)
        .map(([question_id, entry]) => ({
          question_id,
          selected_answer: entry.selected_answer,
          response_status: entry.response_status,
          revision_number: entry.revision_number,
        }));

      if (unsynced.length === 0) {
        setSyncIndicator(
          typeof navigator !== "undefined" && !navigator.onLine
            ? "offline_pending"
            : "all_saved"
        );
        return true;
      }

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setSyncIndicator("offline_pending");
        return false;
      }

      setSyncIndicator("saving");
      try {
        const res = await fetch(`/api/attempts/${attempt.id}/responses`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            responses: unsynced,
            current_question_id: activeQId,
          }),
        });

        if (res.status === 409) {
          // Server deadline passed or attempt already finalised
          router.push(`/results/${attempt.id}`);
          return false;
        }

        if (!res.ok) {
          setSyncIndicator("save_failed");
          return false;
        }

        const data = await res.json();
        if (data.server_now) {
          setAuthoritativeServerNow(data.server_now);
        }

        const acked: Array<{ question_id: string; revision_number: number }> =
          data.saved ?? [];

        await markResponsesSyncedLocal(user.id, attempt.id, acked);

        setResponseMap((prev) => {
          const copy = { ...prev };
          for (const ack of acked) {
            const cur = copy[ack.question_id];
            if (cur && cur.revision_number <= ack.revision_number) {
              copy[ack.question_id] = { ...cur, synced: true };
            }
          }
          return copy;
        });

        setSyncIndicator("all_saved");
        return true;
      } catch {
        setSyncIndicator(
          typeof navigator !== "undefined" && !navigator.onLine
            ? "offline_pending"
            : "save_failed"
        );
        return false;
      }
    },
    [attempt.id, router, user.id]
  );

  // Flush active question time intervals periodically & before submit
  const flushTimeEvents = React.useCallback(
    async (closingQuestionId?: string) => {
      const nowMs = Date.now();
      if (
        closingQuestionId &&
        nowMs - questionViewStartedAtRef.current >= 500
      ) {
        pendingTimeEventsRef.current.push({
          question_id: closingQuestionId,
          started_at: new Date(questionViewStartedAtRef.current).toISOString(),
          ended_at: new Date(nowMs).toISOString(),
        });
        questionViewStartedAtRef.current = nowMs;
      }

      if (
        pendingTimeEventsRef.current.length === 0 ||
        (typeof navigator !== "undefined" && !navigator.onLine)
      ) {
        return;
      }

      const batch = pendingTimeEventsRef.current.splice(0, 50);
      try {
        await fetch(`/api/attempts/${attempt.id}/events`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: browserSessionIdRef.current,
            events: batch,
          }),
        });
      } catch {
        // Put back if offline
        pendingTimeEventsRef.current.unshift(...batch);
      }
    },
    [attempt.id]
  );

  // Handle online/offline browser reconnection
  React.useEffect(() => {
    const onOnline = () => {
      setSyncIndicator("reconnecting");
      void fetch(`/api/attempts/${attempt.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_type: "online" }),
      }).catch(() => {});
      void flushSyncQueue(responseMap, currentQuestionId);
      void flushTimeEvents(currentQuestionId);
    };

    const onOffline = () => {
      setSyncIndicator("offline_pending");
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [attempt.id, currentQuestionId, flushSyncQueue, flushTimeEvents, responseMap]);

  // Background retry every 5s when unsynced items exist
  React.useEffect(() => {
    const hasUnsynced = Object.values(responseMap).some(
      (r) => !r.synced && r.revision_number > 0
    );
    if (!hasUnsynced) return;
    const timer = setTimeout(() => {
      void flushSyncQueue(responseMap, currentQuestionId);
    }, 2500);
    return () => clearTimeout(timer);
  }, [responseMap, currentQuestionId, flushSyncQueue]);

  // Tab-switch & visibility integrity tracking (Section 23)
  React.useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenStartedAtRef.current = Date.now();
        void fetch(`/api/attempts/${attempt.id}/events`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event_type: "tab_hidden" }),
          keepalive: true,
        }).catch(() => {});
      } else if (document.visibilityState === "visible") {
        const dur =
          hiddenStartedAtRef.current !== null
            ? Math.max(
                0,
                Math.round((Date.now() - hiddenStartedAtRef.current) / 100) / 10
              )
            : null;
        hiddenStartedAtRef.current = null;
        questionViewStartedAtRef.current = Date.now();
        void fetch(`/api/attempts/${attempt.id}/events`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_type: "tab_visible",
            duration_seconds: dur,
          }),
        }).catch(() => {});
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [attempt.id]);

  // Shared Room Realtime Partner Progress & Presence Heartbeat
  useRealtimeChannel(
    attempt.room_id ? `room:${attempt.room_id}` : null,
    (evt) => {
      if (evt.event === "partner_progress") {
        const p = evt.payload as unknown as SanitizedPartnerProgress;
        if (p.user_id && p.user_id !== user.id) {
          setPartnerProgress(p);
        }
      } else if (evt.event === "partner_submitted") {
        const p = evt.payload as { userId?: string; submission_status?: string };
        if (p.userId && p.userId !== user.id) {
          setPartnerProgress((prev) =>
            prev
              ? {
                  ...prev,
                  submission_status:
                    (p.submission_status as SanitizedPartnerProgress["submission_status"]) ??
                    "submitted",
                }
              : prev
          );
        }
      } else if (evt.event === "presence_heartbeat") {
        const p = evt.payload as { userId?: string; isOnline?: boolean };
        if (p.userId && p.userId !== user.id) {
          setPartnerProgress((prev) =>
            prev ? { ...prev, is_online: p.isOnline ?? true } : prev
          );
        }
      }
    }
  );

  React.useEffect(() => {
    if (!attempt.room_id) return;
    const hb = setInterval(() => {
      void fetch(`/api/rooms/${attempt.room_id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "heartbeat", is_online: true }),
      }).catch(() => {});
    }, 15_000);
    return () => clearInterval(hb);
  }, [attempt.room_id]);

  // Submit handler (idempotent)
  const executeSubmission = React.useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await flushTimeEvents(currentQuestionId);
      await flushSyncQueue(responseMap, currentQuestionId);

      const res = await fetch(`/api/attempts/${attempt.id}/submit`, {
        method: "POST",
      });
      if (res.ok || res.status === 409) {
        await clearAttemptLocalCache(user.id, attempt.id);
        router.push(`/results/${attempt.id}`);
        router.refresh();
        return;
      }
    } finally {
      setSubmitting(false);
    }
  }, [
    attempt.id,
    currentQuestionId,
    flushSyncQueue,
    flushTimeEvents,
    responseMap,
    router,
    submitting,
    user.id,
  ]);

  // Prefetch nearby question diagram images (next 3 and previous 2 questions — Section 7)
  const prefetchedUrlsRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    const start = Math.max(0, currentIndex - 2);
    const end = Math.min(questions.length - 1, currentIndex + 3);
    for (let i = start; i <= end; i++) {
      const q = questions[i];
      const urls = [
        q?.image_url,
        ...(q?.options.map((o) => o.image_path) ?? []),
      ].filter((u): u is string => Boolean(u));

      for (const u of urls) {
        if (!prefetchedUrlsRef.current.has(u)) {
          prefetchedUrlsRef.current.add(u);
          const img = new Image();
          img.src = u;
        }
      }
    }
  }, [currentIndex, questions]);

  const handleTimerExpire = React.useCallback(() => {
    if (!autoSubmittedRef.current) {
      autoSubmittedRef.current = true;
      void executeSubmission();
    }
  }, [executeSubmission]);

  // Mutate a question's response & immediately persist to IndexedDB + Server
  const mutateResponse = React.useCallback(
    (
      questionId: string,
      nextAnswer: string | null,
      nextStatus: ResponseStatus,
      navigateToQuestionId?: string
    ) => {
      setResponseMap((prev) => {
        const cur = prev[questionId] ?? {
          selected_answer: null,
          response_status: "not_visited",
          revision_number: 0,
          synced: true,
        };
        const nextRev = cur.revision_number + 1;
        const updatedMap: Record<string, LocalResponseEntry> = {
          ...prev,
          [questionId]: {
            selected_answer: nextAnswer,
            response_status: nextStatus,
            revision_number: nextRev,
            synced: false,
          },
        };

        void saveQueuedResponseLocal({
          userId: user.id,
          attemptId: attempt.id,
          questionId,
          selectedAnswer: nextAnswer,
          responseStatus: nextStatus,
          revisionNumber: nextRev,
          synced: false,
        });

        const destQ = navigateToQuestionId ?? questionId;
        if (
          navigateToQuestionId &&
          updatedMap[navigateToQuestionId]?.response_status === "not_visited"
        ) {
          const destRev =
            (updatedMap[navigateToQuestionId]?.revision_number ?? 0) + 1;
          updatedMap[navigateToQuestionId] = {
            selected_answer: null,
            response_status: "not_answered",
            revision_number: destRev,
            synced: false,
          };
          void saveQueuedResponseLocal({
            userId: user.id,
            attemptId: attempt.id,
            questionId: navigateToQuestionId,
            selectedAnswer: null,
            responseStatus: "not_answered",
            revisionNumber: destRev,
            synced: false,
          });
        }

        void flushSyncQueue(updatedMap, destQ);
        return updatedMap;
      });

      if (navigateToQuestionId && navigateToQuestionId !== currentQuestionId) {
        void flushTimeEvents(currentQuestionId);
        setCurrentQuestionId(navigateToQuestionId);
        void saveCurrentQuestionLocal(
          user.id,
          attempt.id,
          navigateToQuestionId
        );
      }
    },
    [attempt.id, currentQuestionId, flushSyncQueue, flushTimeEvents, user.id]
  );

  const navigateToQuestion = React.useCallback(
    (targetQuestionId: string) => {
      if (targetQuestionId === currentQuestionId) return;
      void flushTimeEvents(currentQuestionId);
      setCurrentQuestionId(targetQuestionId);
      void saveCurrentQuestionLocal(user.id, attempt.id, targetQuestionId);
      setMobilePaletteOpen(false);

      setResponseMap((prev) => {
        const targetEntry = prev[targetQuestionId];
        if (!targetEntry || targetEntry.response_status !== "not_visited") {
          void flushSyncQueue(prev, targetQuestionId);
          return prev;
        }
        const nextRev = targetEntry.revision_number + 1;
        const updated = {
          ...prev,
          [targetQuestionId]: {
            selected_answer: null,
            response_status: "not_answered" as ResponseStatus,
            revision_number: nextRev,
            synced: false,
          },
        };
        void saveQueuedResponseLocal({
          userId: user.id,
          attemptId: attempt.id,
          questionId: targetQuestionId,
          selectedAnswer: null,
          responseStatus: "not_answered",
          revisionNumber: nextRev,
          synced: false,
        });
        void flushSyncQueue(updated, targetQuestionId);
        return updated;
      });
    },
    [attempt.id, currentQuestionId, flushSyncQueue, flushTimeEvents, user.id]
  );

  // Palette counts across all 5 NTA states
  const paletteStats = React.useMemo(() => {
    const counts = {
      not_visited: 0,
      not_answered: 0,
      answered: 0,
      marked_for_review: 0,
      answered_and_marked_for_review: 0,
    };
    for (const q of questions) {
      const st = responseMap[q.id]?.response_status ?? "not_visited";
      counts[st] += 1;
    }
    return counts;
  }, [questions, responseMap]);

  const totalAnsweredCount =
    paletteStats.answered + paletteStats.answered_and_marked_for_review;

  const handleSelectMcq = (label: "A" | "B" | "C" | "D") => {
    if (!activeQuestion) return;
    const curStatus = activeResponse?.response_status ?? "not_answered";
    const isReview =
      curStatus === "marked_for_review" ||
      curStatus === "answered_and_marked_for_review";
    // Persist immediately without waiting for Save & Next!
    mutateResponse(
      activeQuestion.id,
      label,
      isReview ? "answered_and_marked_for_review" : "answered"
    );
  };

  const handleNumericalChange = (rawVal: string) => {
    if (!activeQuestion) return;
    // Allow empty, minus sign, decimal point, and digits
    if (rawVal !== "" && !/^[+-]?\d*\.?\d*$/.test(rawVal)) {
      return;
    }
    const trimmed = rawVal.trim();
    const hasNumericValue =
      trimmed.length > 0 && trimmed !== "-" && trimmed !== "+" && trimmed !== ".";
    const curStatus = activeResponse?.response_status ?? "not_answered";
    const isReview =
      curStatus === "marked_for_review" ||
      curStatus === "answered_and_marked_for_review";

    const nextStatus: ResponseStatus = hasNumericValue
      ? isReview
        ? "answered_and_marked_for_review"
        : "answered"
      : isReview
      ? "marked_for_review"
      : "not_answered";

    mutateResponse(
      activeQuestion.id,
      hasNumericValue ? trimmed : rawVal || null,
      nextStatus
    );
  };

  const handleClearResponse = () => {
    if (!activeQuestion) return;
    mutateResponse(activeQuestion.id, null, "not_answered");
  };

  const handleSaveAndNext = () => {
    if (!activeQuestion) return;
    const nextQ = questions[currentIndex + 1]?.id ?? activeQuestion.id;
    const ans = activeResponse?.selected_answer?.trim() || null;
    const hasValidAns =
      ans !== null && ans !== "-" && ans !== "+" && ans !== ".";
    mutateResponse(
      activeQuestion.id,
      hasValidAns ? ans : null,
      hasValidAns ? "answered" : "not_answered",
      nextQ
    );
  };

  const handleMarkForReviewAndNext = () => {
    if (!activeQuestion) return;
    const nextQ = questions[currentIndex + 1]?.id ?? activeQuestion.id;
    const ans = activeResponse?.selected_answer?.trim() || null;
    const hasValidAns =
      ans !== null && ans !== "-" && ans !== "+" && ans !== ".";
    mutateResponse(
      activeQuestion.id,
      hasValidAns ? ans : null,
      hasValidAns ? "answered_and_marked_for_review" : "marked_for_review",
      nextQ
    );
  };

  const renderPaletteButton = (q: ExamQuestionClient) => {
    const st = responseMap[q.id]?.response_status ?? "not_visited";
    const isCurrent = q.id === activeQuestion?.id;

    let shapeAndColor =
      "rounded-md border border-dashed border-zinc-400 bg-zinc-700/25 text-foreground";
    if (st === "not_answered") {
      shapeAndColor = "rounded-md bg-red-600 text-white border border-red-500";
    } else if (st === "answered") {
      shapeAndColor =
        "rounded-md bg-green-600 text-white border border-green-500";
    } else if (st === "marked_for_review") {
      shapeAndColor =
        "rounded-full bg-purple-700 text-white border border-purple-500";
    } else if (st === "answered_and_marked_for_review") {
      shapeAndColor =
        "rounded-full bg-purple-700 text-white border border-purple-500";
    }

    return (
      <button
        key={q.id}
        type="button"
        data-testid={`palette-q-${q.display_order}`}
        data-state={st}
        aria-label={`Question ${q.display_order} (${st.replace(/_/g, " ")})`}
        onClick={() => {
          navigateToQuestion(q.id);
          setMobilePaletteOpen(false);
        }}
        className={cn(
          "relative h-9 w-9 text-xs font-semibold tabular-nums flex items-center justify-center cursor-pointer",
          shapeAndColor,
          isCurrent && "ring-2 ring-accent ring-offset-2 ring-offset-surface"
        )}
      >
        {q.display_order}
        {st === "answered_and_marked_for_review" ? (
          <span
            aria-hidden="true"
            className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-green-400 border-2 border-surface"
          />
        ) : null}
      </button>
    );
  };

  const renderPaletteContent = () => (
    <div className="flex flex-col h-full">
      {/* Live Sanitized Partner Progress Panel (Shared Room Only — Section 12) */}
      {attempt.room_id && partnerProgress ? (
        <div
          data-testid="partner-progress-panel"
          className="p-3 border-b border-border bg-elevated/60 space-y-2"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5 text-accent" />
              {partnerProgress.display_name.split(" ")[0]}
            </span>
            <Badge
              variant={partnerProgress.is_online ? "success" : "warning"}
              className="text-[10px]"
            >
              {partnerProgress.is_online ? "Online" : "Offline"}
            </Badge>
          </div>
          <div className="flex items-center justify-between text-[11px] text-secondary tabular-nums">
            <span>
              Attempted: {partnerProgress.attempted_count} /{" "}
              {partnerProgress.total_questions}
            </span>
            <span>
              {partnerProgress.submission_status === "submitted" ||
              partnerProgress.submission_status === "auto_submitted"
                ? "Submitted"
                : `${partnerProgress.progress_percentage}%`}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-border overflow-hidden">
            <div
              style={{ width: `${partnerProgress.progress_percentage}%` }}
              className={cn(
                "h-full transition-all",
                partnerProgress.student_slug === "vaishnavi"
                  ? "bg-vaishnavi"
                  : "bg-kunal"
              )}
            />
          </div>
        </div>
      ) : null}

      {/* 5-State Counts Summary */}
      <div className="p-3 border-b border-border grid grid-cols-2 gap-1.5 text-[11px] tabular-nums">
        <div className="flex items-center gap-1.5">
          <span className="h-4 w-4 rounded bg-green-600 text-white text-[10px] font-bold flex items-center justify-center">
            {paletteStats.answered}
          </span>
          <span className="text-secondary">Answered</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-4 w-4 rounded bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">
            {paletteStats.not_answered}
          </span>
          <span className="text-secondary">Not Answered</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-4 w-4 rounded border border-dashed border-zinc-400 text-[10px] font-bold flex items-center justify-center">
            {paletteStats.not_visited}
          </span>
          <span className="text-secondary">Not Visited</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-4 w-4 rounded-full bg-purple-700 text-white text-[10px] font-bold flex items-center justify-center">
            {paletteStats.marked_for_review}
          </span>
          <span className="text-secondary">Review (0M)</span>
        </div>
        <div className="col-span-2 flex items-center gap-1.5">
          <span className="relative h-4 w-4 rounded-full bg-purple-700 text-white text-[10px] font-bold flex items-center justify-center">
            {paletteStats.answered_and_marked_for_review}
            <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-green-400" />
          </span>
          <span className="text-secondary">
            Answered &amp; Review (Evaluated)
          </span>
        </div>
      </div>

      {/* Question Number Grid */}
      <div className="flex-1 overflow-y-auto p-3">
        <div className="text-xs font-semibold text-secondary mb-2">
          Question Palette
        </div>
        <div className="grid grid-cols-5 gap-2">
          {questions.map(renderPaletteButton)}
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-screen flex flex-col bg-background text-foreground overflow-hidden">
      {/* Top Examination Bar (Section 10) */}
      <header className="h-14 px-3 sm:px-5 border-b border-border bg-surface flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-accent text-accent-foreground font-bold text-xs flex items-center justify-center shrink-0">
            JD
          </div>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-semibold truncate">
              {attempt.test_title}
            </div>
            <div className="text-[11px] text-secondary truncate">
              Candidate: {user.display_name} • Answered {totalAnsweredCount}/
              {questions.length}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          {/* Sync / Offline Queue Status Badge (Section 26) */}
          <div
            data-testid="sync-status-badge"
            className={cn(
              "hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium",
              syncIndicator === "all_saved" &&
                "border-success/30 bg-success/10 text-success",
              syncIndicator === "saving" &&
                "border-accent/30 bg-accent/10 text-accent",
              syncIndicator === "offline_pending" &&
                "border-warning/40 bg-warning/15 text-warning",
              syncIndicator === "reconnecting" &&
                "border-accent/30 bg-accent/10 text-accent",
              syncIndicator === "save_failed" &&
                "border-error/40 bg-error/15 text-error"
            )}
          >
            {syncIndicator === "offline_pending" ? (
              <>
                <WifiOff className="h-3 w-3" />
                Offline — changes pending
              </>
            ) : syncIndicator === "saving" ? (
              <>
                <Wifi className="h-3 w-3" />
                Saving...
              </>
            ) : syncIndicator === "reconnecting" ? (
              <>
                <Wifi className="h-3 w-3" />
                Reconnecting...
              </>
            ) : syncIndicator === "save_failed" ? (
              <>
                <AlertTriangle className="h-3 w-3" />
                Save failed
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3 w-3" />
                All changes saved
              </>
            )}
          </div>

          {/* Mode Toggle if PDF available */}
          {attempt.can_switch_pdf_mode && initialSession.pdf_signed_url ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid="toggle-pdf-mode"
              onClick={() =>
                setViewMode((m) =>
                  m === "structured" ? "original_pdf" : "structured"
                )
              }
              className="hidden md:inline-flex"
            >
              <FileText className="h-3.5 w-3.5" />
              {viewMode === "structured" ? "PDF Split View" : "Structured View"}
            </Button>
          ) : null}

          {/* Isolated Server-Authoritative Timer (Zero full-page re-renders per second) */}
          <ExamTimer
            expiresAtIso={attempt.expires_at}
            serverNowIso={authoritativeServerNow}
            initialRemainingSeconds={attempt.remaining_seconds}
            onWarning={setTimeWarningBanner}
            onExpire={handleTimerExpire}
          />

          {/* Mobile Palette Drawer Trigger */}
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label="Open question palette"
            data-testid="mobile-palette-trigger"
            onClick={() => setMobilePaletteOpen(true)}
            className="lg:hidden"
          >
            <LayoutGrid className="h-4 w-4" />
          </Button>

          {/* Submit Button */}
          <Button
            type="button"
            size="sm"
            data-testid="open-submit-modal"
            disabled={submitting}
            onClick={() => setSubmitModalOpen(true)}
          >
            <Send className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Submit</span>
          </Button>
        </div>
      </header>

      {/* Time Warning Banner (30 / 15 / 5 / 1 min) */}
      {timeWarningBanner ? (
        <div
          role="status"
          className="px-4 py-1.5 bg-warning/20 border-b border-warning/40 text-warning text-xs flex items-center justify-between"
        >
          <span>{timeWarningBanner}</span>
          <button
            type="button"
            onClick={() => setTimeWarningBanner(null)}
            className="text-xs underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Subject Tabs Bar */}
      <div className="h-10 px-3 sm:px-5 border-b border-border bg-elevated/40 flex items-center justify-between gap-2 overflow-x-auto shrink-0">
        <div className="flex items-center gap-1.5">
          {distinctSubjects.map((subj) => {
            const isActiveSubj = activeQuestion?.subject_id === subj.id;
            return (
              <button
                key={subj.id}
                type="button"
                data-testid={`subject-tab-${subj.name.toLowerCase()}`}
                onClick={() => navigateToQuestion(subj.firstQuestionId)}
                className={cn(
                  "px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap",
                  isActiveSubj
                    ? "bg-accent text-accent-foreground"
                    : "bg-surface text-secondary border border-border hover:text-foreground"
                )}
              >
                {subj.name}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() =>
            setZoomLevel((z) => (z === 100 ? 115 : z === 115 ? 130 : 100))
          }
          className="text-xs text-secondary hover:text-foreground inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <ZoomIn className="h-3.5 w-3.5" />
          {zoomLevel}%
        </button>
      </div>

      {/* Main Workspace (Structured CBT or Split-Screen Original PDF + Right Palette) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Optional Left Split-Screen Original PDF Pane (Mode B) */}
        {viewMode === "original_pdf" && initialSession.pdf_signed_url ? (
          <div className="w-1/2 border-r border-border p-2 hidden md:block h-full">
            <PdfPageViewer
              pdfUrl={initialSession.pdf_signed_url}
              targetPage={activeQuestion?.pdf_page ?? 1}
              highlightBox={activeQuestion?.pdf_bounding_box ?? null}
            />
          </div>
        ) : null}

        {/* Question & Controls Column */}
        <div className="flex-1 flex flex-col min-w-0 h-full">
          {activeQuestion ? (
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
              {/* Mobile PDF viewer inline when Original PDF mode selected on small screen */}
              {viewMode === "original_pdf" && initialSession.pdf_signed_url ? (
                <div className="md:hidden h-80">
                  <PdfPageViewer
                    pdfUrl={initialSession.pdf_signed_url}
                    targetPage={activeQuestion.pdf_page ?? 1}
                    highlightBox={activeQuestion.pdf_bounding_box}
                  />
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
                <div className="flex items-center gap-2">
                  <span
                    data-testid="active-question-heading"
                    className="font-semibold text-base tabular-nums"
                  >
                    Question {activeQuestion.display_order}
                  </span>
                  <Badge variant="outline">
                    {activeQuestion.subject_name} • Sec {activeQuestion.section}
                  </Badge>
                  <Badge variant="outline" className="uppercase">
                    {activeQuestion.question_type}
                  </Badge>
                </div>

                <div className="flex items-center gap-2 text-xs tabular-nums">
                  <Badge variant="success">
                    +{activeQuestion.positive_marks}
                  </Badge>
                  <Badge variant="error">
                    −{activeQuestion.negative_marks}
                  </Badge>
                </div>
              </div>

              <div
                style={{ fontSize: `${zoomLevel}%` }}
                className="space-y-5 max-w-3xl"
              >
                <MathText
                  text={activeQuestion.question_text}
                  className="text-foreground"
                />

                {activeQuestion.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={activeQuestion.image_url}
                    alt={`Diagram for Question ${activeQuestion.display_order}`}
                    className="max-h-72 rounded-lg border border-border bg-white p-2"
                  />
                ) : null}

                {/* Answer Input Area */}
                {activeQuestion.question_type === "mcq" ? (
                  <div
                    role="radiogroup"
                    aria-label={`Options for Question ${activeQuestion.display_order}`}
                    className="space-y-2.5 pt-2"
                  >
                    {(activeQuestion.options.length > 0
                      ? activeQuestion.options
                      : (["A", "B", "C", "D"] as const).map((lbl) => ({
                          id: lbl,
                          question_id: activeQuestion.id,
                          option_label: lbl,
                          option_text: `Option (${lbl}) in PDF`,
                          image_path: null,
                        }))
                    ).map((opt) => {
                      const selected =
                        activeResponse?.selected_answer === opt.option_label;
                      return (
                        <button
                          key={opt.option_label}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          data-testid={`mcq-option-${opt.option_label}`}
                          onClick={() => handleSelectMcq(opt.option_label)}
                          className={cn(
                            "w-full text-left p-3.5 rounded-xl border flex items-start gap-3 transition-colors cursor-pointer",
                            selected
                              ? "border-accent bg-accent/15 text-foreground"
                              : "border-border bg-surface hover:border-border-strong"
                          )}
                        >
                          <span
                            className={cn(
                              "h-6 w-6 rounded-full border text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5",
                              selected
                                ? "border-accent bg-accent text-accent-foreground"
                                : "border-border-strong text-secondary"
                            )}
                          >
                            {opt.option_label}
                          </span>
                          <div className="flex-1 min-w-0">
                            <MathText text={opt.option_text} />
                            {opt.image_path ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={opt.image_path}
                                alt={`Option ${opt.option_label}`}
                                className="max-h-40 mt-2 rounded border border-border bg-white p-1"
                              />
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl border border-border bg-surface space-y-2 max-w-sm">
                    <label
                      htmlFor="numerical-answer-input"
                      className="text-xs font-medium text-secondary block"
                    >
                      Enter Numerical Value Answer (Integers, Decimals &amp; Negatives supported)
                    </label>
                    <Input
                      id="numerical-answer-input"
                      data-testid="numerical-answer-input"
                      inputMode="decimal"
                      value={activeResponse?.selected_answer ?? ""}
                      onChange={(e) => handleNumericalChange(e.target.value)}
                      placeholder="e.g., 12 or -4.5"
                      className="font-mono text-base tabular-nums"
                    />
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* Sticky Bottom Controls (Section 10) */}
          <footer className="px-3 sm:px-6 py-3 border-t border-border bg-surface flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="btn-prev-question"
                disabled={currentIndex <= 0}
                onClick={() => {
                  const prevQ = questions[currentIndex - 1];
                  if (prevQ) navigateToQuestion(prevQ.id);
                }}
              >
                <ChevronLeft className="h-4 w-4" />
                Previous
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="btn-clear-response"
                onClick={handleClearResponse}
              >
                <Eraser className="h-3.5 w-3.5" />
                Clear Response
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="btn-mark-review-next"
                onClick={handleMarkForReviewAndNext}
              >
                <Flag className="h-3.5 w-3.5 text-purple-400" />
                Mark for Review &amp; Next
              </Button>

              <Button
                type="button"
                size="sm"
                data-testid="btn-save-next"
                onClick={handleSaveAndNext}
              >
                Save &amp; Next
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </footer>
        </div>

        {/* Desktop Right Question Palette Sidebar */}
        <aside className="hidden lg:flex w-72 border-l border-border bg-surface shrink-0 flex-col">
          {renderPaletteContent()}
        </aside>
      </div>

      {/* Mobile Question Palette Drawer */}
      {mobilePaletteOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Question palette drawer"
        >
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobilePaletteOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[88vw] bg-surface border-l border-border h-full flex flex-col">
            <div className="h-12 px-3 border-b border-border flex items-center justify-between">
              <span className="text-xs font-semibold">Question Palette</span>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                className="p-1 text-secondary hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-hidden">{renderPaletteContent()}</div>
          </div>
        </div>
      ) : null}

      {/* Submission Confirmation Dialog */}
      {submitModalOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm examination submission"
        >
          <div className="w-full max-w-md rounded-xl border border-border bg-surface p-5 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold">
                Confirm Examination Submission
              </h2>
              <p className="text-xs text-secondary">
                Once submitted, your answers are locked and evaluated on the server.
                {attempt.room_id
                  ? " Because this is a shared examination room, scores and solutions unlock as soon as both partners finish."
                  : ""}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs tabular-nums p-3 rounded-lg bg-elevated border border-border">
              <div>
                Answered: <strong>{paletteStats.answered}</strong>
              </div>
              <div>
                Answered &amp; Review:{" "}
                <strong>{paletteStats.answered_and_marked_for_review}</strong>
              </div>
              <div>
                Not Answered: <strong>{paletteStats.not_answered}</strong>
              </div>
              <div>
                Review (Unanswered):{" "}
                <strong>{paletteStats.marked_for_review}</strong>
              </div>
              <div className="col-span-2">
                Not Visited: <strong>{paletteStats.not_visited}</strong>
              </div>
            </div>

            {syncIndicator === "offline_pending" ? (
              <div className="p-2.5 rounded-lg border border-warning/40 bg-warning/10 text-warning text-xs">
                Warning: You appear to be offline. Reconnect before submitting so pending local changes reach the server before expiration.
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSubmitModalOpen(false)}
              >
                Return to Paper
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="confirm-submit-exam"
                disabled={submitting}
                onClick={() => void executeSubmission()}
              >
                {submitting ? "Submitting..." : "Confirm & Finalise Attempt"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
