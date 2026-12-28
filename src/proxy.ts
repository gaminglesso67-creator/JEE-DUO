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

  // 1. Supabase Cloud SSR Auth path: validate & refresh session via @supabase/ssr getUser()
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

    // IMPORTANT: Always use getUser() on the server (never getSession()) to verify JWT authenticity.
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (pathname === "/") {
      const dest = user ? "/dashboard" : "/login";
      return NextResponse.redirect(new URL(dest, request.url));
    }

    if (!user) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }

    return response;
  }

  // 2. Local PGlite / Parity Engine Auth path (development & automated E2E)
  const localToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  if (pathname === "/") {
    const dest = localToken ? "/dashboard" : "/login";
    return NextResponse.redirect(new URL(dest, request.url));
  }

  if (!localToken) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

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

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|sw.js|manifest.json).*)",
  ],
};
