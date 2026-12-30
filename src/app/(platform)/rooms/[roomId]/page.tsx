"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  CheckCircle2,
  Clock,
  Lock,
  Play,
  Trophy,
  UserCheck,
  Users,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/primitives";
import { ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { useRealtimeChannel } from "@/lib/realtime/use-realtime";
import { formatDurationHuman } from "@/lib/utils";

interface ParticipantView {
  user_id: string;
  display_name: string;
  student_slug: string | null;
  avatar_url: string | null;
  is_online: boolean;
  is_ready: boolean;
  attempted_count: number;
  total_questions: number;
  progress_percentage: number;
  submission_status:
    | "not_started"
    | "in_progress"
    | "submitted"
    | "auto_submitted";
  attempt_id: string | null;
}

export default function SharedRoomLobbyPage() {
  const params = useParams<{ roomId: string }>();
  const roomId = params.roomId;
  const router = useRouter();

  const [currentUserId, setCurrentUserId] = React.useState<string | null>(null);
  const [room, setRoom] = React.useState<Record<string, unknown> | null>(null);
  const [participants, setParticipants] = React.useState<ParticipantView[]>([]);
  const [roster, setRoster] = React.useState<
    Array<{ id: string; display_name: string; student_slug: string | null }>
  >([]);
  const [acknowledged, setAcknowledged] = React.useState(false);
  const [countdownRemaining, setCountdownRemaining] = React.useState<
    number | null
  >(null);
  const [loading, setLoading] = React.useState(true);
  const [acting, setActing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const loadRoom = React.useCallback(async () => {
    try {
      const [profRes, roomRes] = await Promise.all([
        fetch("/api/profile"),
        fetch(`/api/rooms/${roomId}`, { cache: "no-store" }),
      ]);
      const profData = await profRes.json();
      const roomData = await roomRes.json();

      if (profRes.ok && profData.user?.id) {
        setCurrentUserId(profData.user.id);
      }

      if (!roomRes.ok) {
        setError(roomData.error || "Shared room not found.");
        return;
      }

      setRoom(roomData.room);
      setParticipants(roomData.participants ?? []);
      setRoster(roomData.expected_roster ?? []);
    } catch {
      setError("Network error while loading shared room.");
    } finally {
      setLoading(false);
    }
  }, [roomId]);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void loadRoom(), 0);
    return () => clearTimeout(handle);
  }, [loadRoom]);

  // Real-time cross-instance lobby sync (2s interval while tab is visible) so partner join/ready/countdown updates without refreshing
  React.useEffect(() => {
    const timer = setInterval(async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch(`/api/rooms/${roomId}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (data.room) setRoom(data.room);
        if (Array.isArray(data.participants)) setParticipants(data.participants);
        if (Array.isArray(data.expected_roster)) setRoster(data.expected_roster);
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [roomId]);

  // Auto-join room when visiting lobby while waiting/ready if not yet joined
  const autoJoinedRef = React.useRef(false);
  React.useEffect(() => {
    if (
      !room ||
      !currentUserId ||
      autoJoinedRef.current ||
      (room.status !== "waiting" && room.status !== "ready")
    ) {
      return;
    }
    const alreadyIn = participants.some((p) => p.user_id === currentUserId);
    if (!alreadyIn) {
      autoJoinedRef.current = true;
      void fetch(`/api/rooms/${roomId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join" }),
      }).then(() => loadRoom());
    }
  }, [room, currentUserId, participants, roomId, loadRoom]);

  // Realtime updates for join, readiness, simultaneous countdown start, progress & result release
  useRealtimeChannel(`room:${roomId}`, () => {
    void loadRoom();
  });

  // Presence heartbeat every 15s
  React.useEffect(() => {
    const id = setInterval(() => {
      void fetch(`/api/rooms/${roomId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "heartbeat", is_online: true }),
      }).catch(() => {});
    }, 15_000);
    return () => clearInterval(id);
  }, [roomId]);

  const myParticipant = participants.find((p) => p.user_id === currentUserId);

  // Server-controlled 5-second countdown -> automatic redirect into active CBT attempt!
  React.useEffect(() => {
    if (!room || !myParticipant?.attempt_id) return;
    if (
      room.status !== "in_progress" &&
      room.status !== "countdown"
    ) {
      return;
    }
    if (
      myParticipant.submission_status === "submitted" ||
      myParticipant.submission_status === "auto_submitted"
    ) {
      return;
    }

    const startAtMs = room.start_at
      ? new Date(String(room.start_at)).getTime()
      : Date.now();
    const serverNowMs = room.server_now
      ? new Date(String(room.server_now)).getTime()
      : Date.now();
    const offset = serverNowMs - Date.now();

    const tick = () => {
      const remMs = startAtMs - (Date.now() + offset);
      if (remMs <= 0) {
        setCountdownRemaining(0);
        router.push(`/exam/${myParticipant.attempt_id}`);
      } else {
        setCountdownRemaining(Math.ceil(remMs / 1000));
      }
    };

    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [room, myParticipant, router]);

  async function handleToggleReady(nextReady: boolean) {
    setError(null);
    if (nextReady && !acknowledged) {
      setError(
        "Please check the examination acknowledgement box before selecting Ready."
      );
      return;
    }
    setActing(true);
    try {
      const res = await fetch(`/api/rooms/${roomId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ready",
          is_ready: nextReady,
          acknowledged_instructions: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not update readiness.");
        return;
      }
      setRoom(data.room);
      setParticipants(data.participants ?? []);
    } finally {
      setActing(false);
    }
  }

  async function handleCancelRoom() {
    setActing(true);
    try {
      const res = await fetch(`/api/rooms/${roomId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      if (res.ok) {
        await loadRoom();
      }
    } finally {
      setActing(false);
    }
  }

  if (loading) return <PageSkeleton cards={2} />;
  if (!room) {
    return (
      <ErrorState
        message={error || "Shared room unavailable."}
        onRetry={loadRoom}
      />
    );
  }

  const status = String(room.status);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold px-2.5 py-1 rounded-md bg-elevated border border-border">
              {String(room.room_code)}
            </span>
            <Badge
              variant={
                status === "completed"
                  ? "success"
                  : status === "cancelled"
                  ? "outline"
                  : "accent"
              }
            >
              {status.replace(/_/g, " ").toUpperCase()}
            </Badge>
          </div>
          <h1 className="type-page-title">{String(room.test_title)}</h1>
          <p className="text-xs text-secondary tabular-nums">
            Version v{Number(room.version_number)} •{" "}
            {Number(room.total_questions)} Questions •{" "}
            {Number(room.maximum_marks)} Maximum Marks • Duration{" "}
            {formatDurationHuman(Number(room.duration_seconds))}
          </p>
        </div>

        {(status === "waiting" || status === "ready") ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={acting}
            onClick={() => void handleCancelRoom()}
          >
            <XCircle className="h-3.5 w-3.5 text-error" />
            Cancel Room
          </Button>
        ) : null}
      </div>

      {/* Synchronized Server 5-Second Countdown Banner */}
      {countdownRemaining !== null && countdownRemaining > 0 ? (
        <Card
          data-testid="room-countdown-banner"
          className="border-accent bg-accent/10 text-center py-6"
        >
          <CardContent className="space-y-2">
            <div className="text-xs font-semibold text-accent uppercase tracking-wider">
              Both Partners Ready — Synchronised Server Start
            </div>
            <div className="text-4xl font-bold tabular-nums text-foreground">
              Starting in {countdownRemaining}s
            </div>
            <p className="text-xs text-secondary">
              Identical start and expiration timestamps assigned on PostgreSQL.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="p-3 rounded-xl border border-error/40 bg-error/10 text-error text-xs"
        >
          {error}
        </div>
      ) : null}

      {/* Both Students' Waiting Lobby / Live Progress Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(roster.length > 0
          ? roster
          : participants.map((p) => ({
              id: p.user_id,
              display_name: p.display_name,
              student_slug: p.student_slug,
            }))
        ).map((member) => {
          const joinedPart = participants.find((p) => p.user_id === member.id);
          const isKunal = member.student_slug === "kunal";

          return (
            <Card
              key={member.id}
              data-testid={`lobby-card-${member.student_slug ?? member.id}`}
              className={
                joinedPart?.is_ready
                  ? "border-success/50"
                  : "border-border"
              }
            >
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`h-9 w-9 rounded-full text-sm font-bold text-white flex items-center justify-center ${
                        isKunal ? "bg-kunal" : "bg-vaishnavi"
                      }`}
                    >
                      {member.display_name.slice(0, 1)}
                    </div>
                    <div>
                      <CardTitle>{member.display_name}</CardTitle>
                      <CardDescription>
                        {joinedPart ? "Joined Room" : "Not Joined Yet"}
                      </CardDescription>
                    </div>
                  </div>

                  <Badge
                    variant={
                      joinedPart?.is_online ? "success" : "outline"
                    }
                  >
                    {joinedPart?.is_online ? "Online" : "Offline"}
                  </Badge>
                </div>
              </CardHeader>

              <CardContent className="space-y-3 text-xs">
                {status === "waiting" || status === "ready" ? (
                  <div className="flex items-center justify-between p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <span className="text-secondary">Readiness</span>
                    {joinedPart?.is_ready ? (
                      <span className="text-success font-semibold inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Ready
                      </span>
                    ) : (
                      <span className="text-warning inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        Waiting
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2 p-3 rounded-lg bg-elevated/60 border border-border tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-secondary">Submission Status</span>
                      <strong className="capitalize">
                        {(joinedPart?.submission_status ?? "not_started").replace(
                          /_/g,
                          " "
                        )}
                      </strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-secondary">Attempted Progress</span>
                      <span>
                        {joinedPart?.attempted_count ?? 0} /{" "}
                        {joinedPart?.total_questions ??
                          Number(room.total_questions)}{" "}
                        ({joinedPart?.progress_percentage ?? 0}%)
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-border overflow-hidden">
                      <div
                        style={{
                          width: `${joinedPart?.progress_percentage ?? 0}%`,
                        }}
                        className={`h-full ${
                          isKunal ? "bg-kunal" : "bg-vaishnavi"
                        }`}
                      />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Waiting Lobby Ready Controls */}
      {(status === "waiting" || status === "ready") && myParticipant ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-accent" />
              Confirm Readiness for Synchronised Start
            </CardTitle>
            <CardDescription>
              The examination timer will NOT start until both Kunal and Vaishnavi select Ready. Results remain hidden on the server until both submit or time expires.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-border bg-elevated/45 cursor-pointer text-xs">
              <input
                type="checkbox"
                data-testid="room-acknowledge-checkbox"
                checked={acknowledged || myParticipant.is_ready}
                disabled={myParticipant.is_ready}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-0.5 h-4 w-4"
              />
              <span>
                I acknowledge the JEE Main CBT marking scheme (+4 / −1 / 0), server-enforced shared deadline, sanitized live partner progress, tab-switch disclosure, and dual-submission result release rules.
              </span>
            </label>

            <div className="flex items-center gap-3">
              {!myParticipant.is_ready ? (
                <Button
                  type="button"
                  size="lg"
                  data-testid="room-ready-btn"
                  disabled={acting}
                  onClick={() => void handleToggleReady(true)}
                >
                  <UserCheck className="h-4 w-4" />
                  {acting ? "Confirming..." : "I Am Ready"}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={acting}
                  onClick={() => void handleToggleReady(false)}
                >
                  Cancel Ready Status
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Reconnect / Awaiting Partner / Released Result Actions */}
      {(status === "in_progress" || status === "awaiting_partner_submission") &&
      myParticipant ? (
        <Card>
          <CardContent className="p-5 flex flex-wrap items-center justify-between gap-4">
            {myParticipant.submission_status === "in_progress" &&
            myParticipant.attempt_id ? (
              <>
                <div>
                  <div className="font-semibold text-sm">
                    Your Shared Examination is In Progress
                  </div>
                  <p className="text-xs text-secondary mt-0.5">
                    Your responses and server timer are preserved. Click to resume immediately.
                  </p>
                </div>
                <Button asChild>
                  <Link href={`/exam/${myParticipant.attempt_id}`}>
                    <Play className="h-4 w-4" />
                    Resume Examination
                  </Link>
                </Button>
              </>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <Lock className="h-5 w-5 text-warning shrink-0" />
                  <div>
                    <div className="font-semibold text-sm">
                      Your Attempt is Submitted — Awaiting Partner
                    </div>
                    <p className="text-xs text-secondary mt-0.5">
                      Scores, keys, and head-to-head comparison unlock automatically once both attempts finalise.
                    </p>
                  </div>
                </div>
                {myParticipant.attempt_id ? (
                  <Button asChild variant="secondary" size="sm">
                    <Link href={`/results/${myParticipant.attempt_id}`}>
                      Open Result Waiting Screen
                    </Link>
                  </Button>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {status === "completed" && myParticipant?.attempt_id ? (
        <Card className="border-success/40 bg-success/5">
          <CardContent className="p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Trophy className="h-5 w-5 text-success" />
              <div>
                <div className="font-semibold text-sm">
                  Both Attempts Finalised — Results Released!
                </div>
                <p className="text-xs text-secondary mt-0.5">
                  View your detailed scorecard, official solutions, and head-to-head breakdown.
                </p>
              </div>
            </div>
            <Button asChild>
              <Link
                href={`/results/${myParticipant.attempt_id}`}
                data-testid="open-shared-results-btn"
              >
                View Released Results &amp; Comparison
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
