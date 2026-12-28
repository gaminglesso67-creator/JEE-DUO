import { NextResponse, type NextRequest } from "next/server";
import {
  clearSessionCookies,
  signInWithEmailPassword,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { LoginSchema } from "@/lib/types";

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rl = checkRateLimit({
    key: `login:${ip}`,
    limit: 20,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Please wait a minute." },
      { status: 429 }
    );
  }

  try {
    const body = await request.json();
    const parsed = LoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid login input." },
        { status: 400 }
      );
    }

    const user = await signInWithEmailPassword(parsed.data);
    return NextResponse.json({ user });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Authentication failed.";
    const status = message.startsWith("FORBIDDEN:")
      ? 403
      : message.startsWith("INVALID_CREDENTIALS:")
      ? 401
      : 400;
    return NextResponse.json(
      { error: message.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}

export async function DELETE() {
  await clearSessionCookies();
  return NextResponse.json({ ok: true });
}
