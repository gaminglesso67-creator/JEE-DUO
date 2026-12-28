import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

const SESSION_COOKIE_NAME = "jee_duo_session";

const PUBLIC_PATHS = ["/login", "/sw.js", "/manifest.json"];

function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"));
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    PUBLIC_PATHS.some(
      (pub) => pathname === pub || pathname.startsWith(`${pub}/`)
    )
  ) {
    return NextResponse.next();
  }

  // Root redirect
  if (pathname === "/") {
    const hasLocal = request.cookies.has(SESSION_COOKIE_NAME);
    const hasSb = hasSupabaseAuthCookie(request);
    const dest = hasLocal || hasSb ? "/dashboard" : "/login";
    return NextResponse.redirect(new URL(dest, request.url));
  }

  const localToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const hasSbCookie = hasSupabaseAuthCookie(request);

  if (!localToken && !hasSbCookie) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (localToken && !hasSbCookie) {
    try {
      const secretRaw =
        process.env.JEE_DUO_SESSION_SECRET?.trim() ||
        (process.env.NODE_ENV !== "production"
          ? "jee-duo-local-dev-only-secret-key-minimum-32-chars-987654"
          : "");
      if (secretRaw) {
        const { payload } = await jwtVerify(
          localToken,
          new TextEncoder().encode(secretRaw)
        );
        // Server Components & API routes re-verify roles against PostgreSQL;
        // Proxy provides fast network-boundary defense-in-depth for /admin.
        if (pathname.startsWith("/admin") && payload.adm !== true) {
          return NextResponse.redirect(
            new URL("/dashboard?denied=admin", request.url)
          );
        }
      }
    } catch {
      const res = NextResponse.redirect(new URL("/login", request.url));
      res.cookies.delete(SESSION_COOKIE_NAME);
      return res;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.json).*)",
  ],
};
