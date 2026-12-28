import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { readLocalSignedObject } from "@/lib/storage/private-storage";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const { token } = await context.params;
    const obj = await readLocalSignedObject(decodeURIComponent(token));

    // Defense-in-depth: answer-keys private bucket is strictly administrator-only
    if (obj.bucket === "answer-keys" && !user.isAdmin) {
      return NextResponse.json(
        { error: "FORBIDDEN: Answer key files are restricted." },
        { status: 403 }
      );
    }

    // Bind signed token to the authenticated user (except public-within-duo avatars)
    if (obj.bucket !== "avatars" && obj.userId !== user.id && !user.isAdmin) {
      return NextResponse.json(
        { error: "FORBIDDEN: Signed URL does not belong to current session." },
        { status: 403 }
      );
    }

    return new NextResponse(new Uint8Array(obj.buffer), {
      status: 200,
      headers: {
        "Content-Type": obj.mimeType,
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Invalid or expired signed asset URL." },
      { status: 403 }
    );
  }
}
