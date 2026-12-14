import { NextRequest, NextResponse } from "next/server";
import { getStagingMaintenanceResponse } from "@/lib/staging-maintenance";

export function middleware(request: NextRequest) {
  const response = getStagingMaintenanceResponse(
    request.nextUrl.pathname,
    request.method,
    process.env.APP_ENV,
    process.env.HR_STAGING_MAINTENANCE_MODE,
  );
  if (!response) return NextResponse.next();
  return new NextResponse(response.body, {
    status: response.status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": response.contentType,
      "Retry-After": "60",
    },
  });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)"],
};
