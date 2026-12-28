// Hosted mode only: send visitors without a session cookie to the sign-in page. This is
// an early redirect, not the security check: every API route and server page checks
// the session itself (app/lib/local-request.ts, app/lib/page-auth.ts).
import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  if (process.env.LEAD_HUNTER_MODE !== "hosted") return NextResponse.next();
  const { pathname } = request.nextUrl;
  // /s/ is the public link of an approved demo website, /p/ of an approved proposal or invoice
  // (Websites service): no sign-in.
  if (pathname === "/login" || pathname.startsWith("/api/") || pathname.startsWith("/s/") || pathname.startsWith("/p/")) return NextResponse.next();
  if (request.cookies.get("lh_session")?.value) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|manifest.webmanifest|app-icon-).*)"],
};
