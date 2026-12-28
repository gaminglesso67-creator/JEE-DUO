import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  completeLocalPasswordRecovery,
  initiatePasswordRecovery,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/security/rate-limit";

const RequestResetSchema = z.object({
  email: z.string().trim().email(),
});

const CompleteResetSchema = z.object({
  email: z.string().trim().email(),
  token: z.string().trim().min(10),
  new_password: z.string().min(8).max(128),
});

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rl = checkRateLimit({
    key: `recover:${ip}`,
    limit: 10,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many recovery requests. Try again later." },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = RequestResetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }

  const outcome = await initiatePasswordRecovery(parsed.data.email);
  return NextResponse.json({
    ok: true,
    deliveredVia: outcome.deliveredVia,
    localDevToken: outcome.localDevToken,
  });
}

export async function PUT(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const parsed = CompleteResetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid reset request." },
      { status: 400 }
    );
  }

  try {
    await completeLocalPasswordRecovery({
      email: parsed.data.email,
      token: parsed.data.token,
      newPassword: parsed.data.new_password,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Password recovery failed." },
      { status: 400 }
    );
  }
}
