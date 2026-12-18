/**
 * DM-Texte für die Interaktions-Kampagne.
 *
 * Drei Situationen:
 *   1. Code-DM  — Person folgt, Code wird zugestellt.
 *   2. Folge-DM — Person folgt nicht, bitte zuerst folgen.
 *   3. Fallback  — Follow-Status nicht ermittelbar, freundliche Rückfrage.
 *
 * Alle Texte auf Deutsch und Englisch. Sprache wird aus dem Reel-Datensatz
 * übernommen (sprache-Feld), da die Caption des Interaktions-Reels dieselbe
 * Sprach-Erkennung durchläuft wie ein Namens-Reel.
 */

/** Der Server läuft in UTC, die Kundschaft sitzt in der Schweiz. */
const ZEITZONE = "Europe/Zurich";

/** Uhrzeit-String im Format HH:MM aus einem Date-Objekt, in Schweizer Zeit. */
function uhrzeit(d: Date): string {
  return d.toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: ZEITZONE,
  });
}

/** "heute", "morgen" oder das Datum (TT.MM.) des Ablaufs, in Schweizer Zeit. */
function tagwort(d: Date, sprache: "de" | "en"): string {
  const tag = (x: Date) => x.toLocaleDateString("en-CA", { timeZone: ZEITZONE });
  const jetzt = new Date();
  if (tag(d) === tag(jetzt)) return sprache === "de" ? "heute" : "today";
  if (tag(d) === tag(new Date(jetzt.getTime() + 24 * 60 * 60 * 1000))) {
    return sprache === "de" ? "morgen" : "tomorrow";
  }
  return d.toLocaleDateString("de-CH", {
    day: "2-digit",
    month: "2-digit",
    timeZone: ZEITZONE,
  });
}

/**
 * Die Code-DM — wird verschickt, sobald die Follow-Prüfung positiv ausfällt.
 *
 * Enthält den Namen (falls bekannt), den Code, den exakten Ablaufzeitpunkt
 * ("bis morgen HH:MM Uhr") und den Shop-Link.
 */
export function formuliereInteraktionCode(
  name: string | null,
  code: string,
  prozent: number,
  gueltigBis: Date,
  sprache: "de" | "en" = "de",
): string {
  const anrede = name ? `Hey ${name}!` : "Hey!";
  const ablauf = uhrzeit(gueltigBis);
  const tag = tagwort(gueltigBis, sprache);
  const stunden = Math.max(1, Math.round((gueltigBis.getTime() - Date.now()) / 3_600_000));

  if (sprache === "de") {
    return (
      `${anrede} 🎉 Hier ist dein persönlicher Code:\n\n` +
      `👉 ${code} 👈\n\n` +
      `Er gibt dir ${prozent}% Rabatt beim Checkout auf www.edgechase.com – ` +
      `gilt die nächsten ${stunden} ${stunden === 1 ? "Stunde" : "Stunden"}, bis ${tag} ${ablauf} Uhr. Viel Spass beim Stöbern! 🛒`
    );
  }
  return (
    `${anrede} 🎉 Here's your personal code:\n\n` +
    `👉 ${code} 👈\n\n` +
    `Use it for ${prozent}% off at checkout on www.edgechase.com – ` +
    `valid for the next ${stunden} ${stunden === 1 ? "hour" : "hours"}, until ${tag} at ${ablauf}. Happy shopping! 🛒`
  );
}

/**
 * Folge-DM — Person folgt dem Konto noch nicht.
 *
 * Freundlich, kurz, kein Druck. Bittet explizit darum, danach kurz zu
 * antworten, damit das 24-Stunden-Fenster offen bleibt.
 */
export function formuliereInteraktionFolge(
  name: string | null,
  prozent: number,
  sprache: "de" | "en" = "de",
): string {
  const anrede = name ? `Hey ${name}!` : "Hey!";

  if (sprache === "de") {
    return (
      `${anrede} 👋 Folge uns zuerst kurz auf Instagram – ` +
      `dann antworte hier einfach mit einem kurzen "Fertig" und dein ${prozent}%-Code ist sofort unterwegs! 🎁`
    );
  }
  return (
    `${anrede} 👋 Follow us on Instagram first – ` +
    `then just reply here with "Done" and your ${prozent}% code is on its way! 🎁`
  );
}

/**
 * Fallback-DM — Follow-Status war nicht abfragbar (privates Profil o. Ä.).
 *
 * Fragt höflich nach, ob die Person dem Konto folgt. Wird nur eingesetzt,
 * wenn die Graph-API keinen Wert zurückliefert.
 */
export function formuliereInteraktionFallback(
  name: string | null,
  prozent: number,
  sprache: "de" | "en" = "de",
): string {
  const anrede = name ? `Hey ${name}!` : "Hey!";

  if (sprache === "de") {
    return (
      `${anrede} 🙌 Folgst du uns schon auf Instagram? ` +
      `Wenn ja, antworte kurz mit "Ja" – dann schick ich dir sofort deinen ${prozent}%-Code! 🎁`
    );
  }
  return (
    `${anrede} 🙌 Are you already following us on Instagram? ` +
    `If yes, just reply with "Yes" and I'll send your ${prozent}% code right away! 🎁`
  );
}

/**
 * Kommentar-DM — Person hat das Reel geteilt, aber noch keinen Kommentar
 * unter dem Reel geschrieben. Bittet darum, zuerst zu kommentieren.
 */
export function formuliereInteraktionKommentar(
  name: string | null,
  sprache: "de" | "en" = "de",
): string {
  const anrede = name ? `Hey ${name}!` : "Hey!";

  if (sprache === "de") {
    return (
      `${anrede} 👋 Schreib zuerst einen Kommentar unter unser Reel – ` +
      `dann antworte hier einfach mit "Fertig" und dein Code ist sofort unterwegs! 🎁`
    );
  }
  return (
    `${anrede} 👋 Leave a comment on our reel first – ` +
    `then just reply here with "Done" and your code is on its way! 🎁`
  );
}
