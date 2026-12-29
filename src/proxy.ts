import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { jwtVerify } from "jose";

const SESSION_COOKIE_NAME = "jee_duo_session";

const PUBLIC_PATHS = ["/login", "/auth/callback", "/sw.js", "/manifest.json"];

function isSupabaseConfiguredInEdge(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  const localForced = process.env.JEE_DUO_LOCAL_ENGINE === "true";
  return (
    !localForced &&
    Boolean(url && key) &&
    !url.includes("your-project-ref") &&
    !key.includes("your-supabase")
  );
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

  // 1. Check valid local JWT session cookie (prevents /login <-> /dashboard redirect loop)
  const localToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  let hasValidLocalSession = false;
  let localIsAdmin = false;

  if (localToken) {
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
        hasValidLocalSession = Boolean(payload.sub);
        localIsAdmin = payload.adm === true;
      }
    } catch {
      hasValidLocalSession = false;
    }
  }

  // 2. Fast-path: if the user already has a valid signed jee_duo_session cookie,
  // skip the remote Supabase Auth network round-trip in proxy.ts (<1ms routing!).
  if (hasValidLocalSession) {
    if (pathname === "/") {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
    if (pathname.startsWith("/admin") && !localIsAdmin) {
      return NextResponse.redirect(
        new URL("/dashboard?denied=admin", request.url)
      );
    }
    return NextResponse.next();
  }

  // 3. Supabase Cloud SSR Auth path: validate & refresh session via @supabase/ssr getUser()
  if (isSupabaseConfiguredInEdge()) {
    let response = NextResponse.next({ request });

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            for (const { name, value } of cookiesToSet) {
              request.cookies.set(name, value);
            }
            response = NextResponse.next({ request });
            for (const { name, value, options } of cookiesToSet) {
              response.cookies.set(name, value, options);
            }
          },
        },
      }
    );

    const {
      data: { user },
    } = await supabase.auth.getUser();

    const isAuthed = Boolean(user) || hasValidLocalSession;

    if (pathname === "/") {
      const dest = isAuthed ? "/dashboard" : "/login";
      return NextResponse.redirect(new URL(dest, request.url));
    }

    if (!isAuthed) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }

    if (!user && hasValidLocalSession && pathname.startsWith("/admin") && !localIsAdmin) {
      return NextResponse.redirect(
        new URL("/dashboard?denied=admin", request.url)
      );
    }

    return response;
  }

  // 3. Local PGlite / Parity Engine Auth path (development & automated E2E)
  if (pathname === "/") {
    const dest = hasValidLocalSession ? "/dashboard" : "/login";
    return NextResponse.redirect(new URL(dest, request.url));
  }

  if (!hasValidLocalSession) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    const res = NextResponse.redirect(loginUrl);
    if (localToken) res.cookies.delete(SESSION_COOKIE_NAME);
    return res;
  }

  if (pathname.startsWith("/admin") && !localIsAdmin) {
    return NextResponse.redirect(
      new URL("/dashboard?denied=admin", request.url)
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.json).*)",
  ],
};
