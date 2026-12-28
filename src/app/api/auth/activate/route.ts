import { NextResponse, type NextRequest } from "next/server";
import {
  getInvitationRosterStatus,
  redeemInvitationAndRegister,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { InviteRedeemSchema } from "@/lib/types";

export async function GET() {
  const roster = await getInvitationRosterStatus();
  return NextResponse.json({ roster });
}

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rl = checkRateLimit({
    key: `activate:${ip}`,
    limit: 15,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many activation attempts. Try again shortly." },
      { status: 429 }
    );
  }

  try {
    const body = await request.json();
    const parsed = InviteRedeemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid registration details." },
        { status: 400 }
      );
    }

    const user = await redeemInvitationAndRegister({
      email: parsed.data.email,
      password: parsed.data.password,
      displayName: parsed.data.display_name,
    });

    return NextResponse.json({ user }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Activation failed.";
    const status = msg.startsWith("FORBIDDEN:")
      ? 403
      : msg.startsWith("CONFLICT:")
      ? 409
      : 400;
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}
