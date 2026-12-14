// Next 16 replaced middleware.ts with proxy.ts. Same role: gate routes before render.

import { type NextRequest, NextResponse } from "next/server";
import { getAppSession } from "@/lib/app-session";
import { isLocalAuth } from "@/lib/auth-mode";
import { resolveCubeAccess } from "@/lib/cube-rbac";

const PUBLIC_ROUTES = new Set<string>(["/", "/about"]);

export async function proxy(request: NextRequest) {
  const { nextUrl } = request;
  const pathname = nextUrl.pathname;

  // API routes authenticate themselves and must return JSON, not an HTML redirect.
  if (pathname.startsWith("/api")) return NextResponse.next();

  if (PUBLIC_ROUTES.has(pathname)) return NextResponse.next();

  const session = await getAppSession("authenticated");

  if (!session) {
    const callbackUrl = encodeURIComponent(
      `${pathname}${nextUrl.search ?? ""}`
    );

    return NextResponse.redirect(
      new URL(`/?callbackUrl=${callbackUrl}`, request.url)
    );
  }

  if (isLocalAuth && session.user) {
    const access = await resolveCubeAccess(session.user.id);
    if (!access) {
      return NextResponse.redirect(new URL("/?devLogin=no-access", request.url));
    }
    if (access && !access.staff && pathname !== "/my-bills") {
      return NextResponse.redirect(new URL("/my-bills", request.url));
    }
    if (access?.staff && (pathname === "/access-pending" || pathname === "/my-bills" ||
        (!access.administrator && (pathname === "/administration" || pathname.startsWith("/administration/"))))) {
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    // APIs authenticate in their handlers. Excluding them also avoids buffering upload bodies in Proxy.
    "/((?!api(?:/|$)|_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|images|fonts).*)",
  ],
};
