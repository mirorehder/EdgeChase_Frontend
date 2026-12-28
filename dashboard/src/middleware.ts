import { NextResponse, type NextRequest } from "next/server";

/**
 * Optionaler Passwortschutz zusätzlich zum Vercel-Login: ist DASHBOARD_PASSWORD
 * gesetzt, verlangt die Seite ein Passwort (Benutzername egal).
 */
export function middleware(request: NextRequest) {
  const passwort = process.env.DASHBOARD_PASSWORD?.trim();
  if (!passwort) return NextResponse.next();

  const kopf = request.headers.get("authorization") ?? "";
  if (kopf.startsWith("Basic ")) {
    try {
      const [, eingabe = ""] = atob(kopf.slice(6)).split(/:(.*)/s);
      if (eingabe === passwort) return NextResponse.next();
    } catch {
      // ungültiger Kopf: wie "nicht angemeldet" behandeln
    }
  }
  return new NextResponse("Anmeldung nötig.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Dashboard"' },
  });
}
