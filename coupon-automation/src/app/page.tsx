import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { spracheDesReels } from "@/lib/instagram/namen";
import { EIGENES_KONTO_HINWEIS, istEffektivAktion } from "@/lib/instagram/verarbeitung";
import { BACKFLIP_LINK } from "@/lib/instagram/backflip";
import { BackflipSchalter } from "./BackflipSchalter";
import { InteraktionSchalter } from "./InteraktionSchalter";
import { PushEinrichten } from "./PushEinrichten";
import { Schalter } from "./Schalter";
import { Uebersteuerung } from "./Uebersteuerung";

/**
 * Die Übersichtsseite des Kommentar-Automaten.
 *
 * Sie ist der Grund, warum der Automat nicht unbeobachtet irgendwo läuft:
 * hier steht, welches Reel wie viele Kommentare bekommen hat, welcher Code an
 * wen ging, ob DM und Antwort ankamen - und was übersprungen wurde und warum.
 * Der Aus-Schalter sitzt bewusst ganz oben.
 */
export const dynamic = "force-dynamic";

/** So weit zurück reicht die Tagesauswertung. */
const TAGE = 14;

function tagesschluessel(datum: Date): string {
  return datum.toISOString().slice(0, 10);
}

function datumLesbar(schluessel: string): string {
  const [jahr, monat, tag] = schluessel.split("-");
  return `${tag}.${monat}.${jahr.slice(2)}`;
}

function zeitLesbar(datum: Date): string {
  return datum.toLocaleString("de-CH", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Ausklappbare Kommentar-Liste eines einzelnen Reels.
 *
 * Bewusst als native <details>: kein JavaScript nötig, funktioniert offline, in
 * der PWA und mit Screenreadern. Der offene Zustand wird nicht gespeichert -
 * bei jedem Nachladen des Dashboards sind alle Reels wieder eingeklappt.
 */
type KommentarZeile = {
  id: string;
  createdAt: Date;
  text: string;
  status: string;
  hinweis: string | null;
  authorUsername: string | null;
  name: string | null;
  couponCode: string | null;
  dmGesendet: boolean;
  antwortGesendet: boolean;
  nachgefasstAm: Date | null;
  codeEingeloestAm: Date | null;
  codeErneutGesendetAm: Date | null;
  codeGesendetAm: Date | null;
  erinnerungGesendetAm: Date | null;
};

function KommentarListe({ eintraege }: { eintraege: KommentarZeile[] }) {
  if (eintraege.length === 0) return null;
  return (
    <details className="ig-reel-kommentare">
      <summary>
        {eintraege.length} {eintraege.length === 1 ? "Kommentar" : "Kommentare"} anzeigen
      </summary>
      <table className="ig-tabelle ig-tabelle-eingebettet">
        <thead>
          <tr>
            <th>Zeit</th>
            <th>Kommentar</th>
            <th>Code</th>
            <th>DM</th>
            <th>Antw.</th>
          </tr>
        </thead>
        <tbody>
          {eintraege.map((zeile) => (
            <tr key={zeile.id} className={zeile.status === "fehler" ? "ig-zeile-fehler" : ""}>
              <td className="ig-schwach">{zeitLesbar(zeile.createdAt)}</td>
              <td>
                {zeile.text.slice(0, 40) || "—"}
                {zeile.authorUsername && (
                  <div className="ig-schwach">@{zeile.authorUsername}</div>
                )}
                {zeile.name && !zeile.couponCode && (
                  <div className="ig-schwach">Name: {zeile.name}</div>
                )}
                {zeile.status !== "verarbeitet" && zeile.hinweis && (
                  <div className="ig-schwach">{zeile.hinweis.slice(0, 90)}</div>
                )}
              </td>
              <td>
                {zeile.couponCode ? (
                  <>
                    <code>{zeile.couponCode}</code>{" "}
                    {zeile.dmGesendet && zeile.codeGesendetAm === null && (
                      <span title="Wartet auf Opt-in-Antwort der Person">⏳</span>
                    )}
                    {zeile.codeErneutGesendetAm && (
                      <span title="Code auf DM-Nachfrage erneut verschickt">📩</span>
                    )}
                    {zeile.nachgefasstAm && !zeile.codeEingeloestAm && (
                      <span title="Nachfass-DM verschickt">🔔</span>
                    )}
                    {zeile.erinnerungGesendetAm && !zeile.codeEingeloestAm && (
                      <span title="Ablauf-Erinnerung verschickt">⏰</span>
                    )}
                    {zeile.codeEingeloestAm && <span title="Eingelöst">✅</span>}
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td>{zeile.couponCode ? (zeile.dmGesendet ? "✓" : "✗") : "—"}</td>
              <td>{zeile.couponCode ? (zeile.antwortGesendet ? "✓" : "✗") : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export default async function StartSeite() {
  const seit = new Date(Date.now() - TAGE * 24 * 60 * 60 * 1000);

  const [
    config,
    interaktionCfg,
    zeilen,
    medien,
    wartend,
    gesamtCodes,
    gesamtEingeloest,
    gesamtNachgefasst,
    gesamtWiederversandt,
    gesamtWartetAufOptin,
    gesamtOptinBeantwortet,
    interaktionTeilnahmen,
    backflipCfg,
    backflipTeilnahmen,
    backflipGesendet,
    backflipFehler,
    backflipKommentare,
  ] = await Promise.all([
    prisma.instagramConfig.findUnique({ where: { id: "default" } }),
    prisma.interaktionConfig.findUnique({ where: { id: "default" } }),
    // Die Menge ist überschaubar - ein paar Kommentare je Reel -, deshalb
    // wird im Speicher ausgewertet statt mit mehreren Aggregat-Abfragen.
    prisma.instagramComment.findMany({
      where: { createdAt: { gte: seit } },
      orderBy: { createdAt: "desc" },
    }),
    // Alle bekannten Reels, nicht nur die automatisch erkannten - sonst liesse
    // sich eine fälschlich übergangene Aktion nirgends von Hand nachtragen.
    prisma.instagramMedia.findMany({ orderBy: { aktualisiertAm: "desc" } }),
    prisma.instagramComment.count({ where: { status: "empfangen" } }),
    prisma.instagramComment.count({ where: { couponCode: { not: null } } }),
    prisma.instagramComment.count({ where: { codeEingeloestAm: { not: null } } }),
    prisma.instagramComment.count({ where: { nachgefasstAm: { not: null } } }),
    prisma.instagramComment.count({ where: { codeErneutGesendetAm: { not: null } } }),
    prisma.instagramComment.count({
      where: { dmGesendet: true, codeGesendetAm: null, couponCode: { not: null } },
    }),
    prisma.instagramComment.count({ where: { codeGesendetAm: { not: null } } }),
    prisma.interaktionTeilnahme.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      where: { status: { not: "uebersprungen" } },
    }),
    prisma.backflipConfig.findUnique({ where: { id: "default" } }),
    prisma.backflipTeilnahme.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.backflipTeilnahme.count({ where: { status: "link_gesendet" } }),
    prisma.backflipTeilnahme.count({ where: { status: "fehler" } }),
    // Alle Kommentare mit "Backflip" - ohne die Schreibweisen "back flip" und
    // "back-flip", die der Ablauf zusätzlich erkennt; als Größenordnung genug.
    prisma.instagramComment.count({ where: { text: { contains: "backflip", mode: "insensitive" } } }),
  ]);

  const verarbeitet = zeilen.filter((z) => z.status === "verarbeitet");
  const heute = tagesschluessel(new Date());
  const heutige = zeilen.filter((z) => tagesschluessel(z.createdAt) === heute);
  const fehlerhafte = zeilen.filter((z) => z.status === "fehler");

  // Wie lange zwischen Eingang und Erledigung vergeht. Das ist die Zahl, um
  // die es bei der ganzen Umstellung ging - vorher war es bis zu ein Tag.
  const dauern = verarbeitet
    .map((z) => (z.updatedAt.getTime() - z.createdAt.getTime()) / 1000)
    .filter((s) => s >= 0 && s < 3600)
    .sort((a, b) => a - b);
  const mittlereDauer = dauern.length ? dauern[Math.floor(dauern.length / 2)] : null;

  const dmQuote = verarbeitet.length
    ? Math.round((verarbeitet.filter((z) => z.dmGesendet).length / verarbeitet.length) * 100)
    : null;

  // Tage absteigend, aber nur solche mit Kommentaren - leere Zeilen sagen
  // nichts und blähen die Tabelle auf.
  const proTag = new Map<string, typeof zeilen>();
  for (const zeile of zeilen) {
    const schluessel = tagesschluessel(zeile.createdAt);
    proTag.set(schluessel, [...(proTag.get(schluessel) ?? []), zeile]);
  }

  // Für den Verlauf zählen auch die leeren Tage - eine Lücke ist die
  // Information, dass an dem Tag nichts kam, und nicht das Fehlen des Tages.
  const verlauf = Array.from({ length: TAGE }, (_, i) => {
    const datum = new Date(Date.now() - (TAGE - 1 - i) * 24 * 60 * 60 * 1000);
    const schluessel = tagesschluessel(datum);
    return { schluessel, anzahl: proTag.get(schluessel)?.length ?? 0 };
  });
  const hoechstwert = Math.max(...verlauf.map((t) => t.anzahl), 1);

  const proReel = new Map<string, typeof zeilen>();
  for (const zeile of zeilen) {
    proReel.set(zeile.mediaId, [...(proReel.get(zeile.mediaId) ?? []), zeile]);
  }

  // Sichtbar heisst: ohne eigene Antworten. Sie zählen in den Roh-Statistiken
  // (proReel), sollen aber in der ausklappbaren Kommentar-Liste nicht auftauchen,
  // sonst wiederholt sich das Bild bei jedem beantworteten Kommentar.
  const sichtbareProReel = new Map<string, typeof zeilen>();
  for (const zeile of zeilen) {
    if (zeile.hinweis === EIGENES_KONTO_HINWEIS) continue;
    sichtbareProReel.set(zeile.mediaId, [
      ...(sichtbareProReel.get(zeile.mediaId) ?? []),
      zeile,
    ]);
  }

  // Übersteuerung geht vor Texterkennung - dieselbe Regel wie beim
  // Verarbeiten selbst (istEffektivAktion in verarbeitung.ts), sonst würde
  // die Übersicht etwas anderes zeigen als das, wonach tatsächlich
  // entschieden wird.
  const aktiveMedien = medien.filter(istEffektivAktion);
  // Nur die zuletzt gesehenen, sonst wächst diese Liste mit jedem
  // durchlaufenden Reel unbegrenzt - und ein Reel von vor Wochen von Hand
  // nachzutragen ist selten eilig.
  const andereMedien = medien.filter((m) => !istEffektivAktion(m)).slice(0, 15);

  const uebersprungen = zeilen.filter((z) => z.status === "uebersprungen");
  const gruende = new Map<string, number>();
  for (const zeile of uebersprungen) {
    const grund = zeile.hinweis ?? "Ohne Angabe";
    gruende.set(grund, (gruende.get(grund) ?? 0) + 1);
  }

  return (
    <main>
      <h1>Instagram-Kommentar-Automat</h1>
      <p className="subtitle">
        Kommentiert jemand seinen Namen unter einem Promo-Reel, entsteht ein Gutschein über{" "}
        {config?.rabattProzent ?? 25}% ({config?.gueltigTage ?? 7} Tage, einmal einlösbar).
        Erst-DM ist eine Ja-Nachfrage, der Code kommt in der zweiten DM nach der Antwort.
        Öffentlicher Reply weist auf Nachrichtenanfragen hin. Ausgelöst von Instagram, nicht von
        einem Zeitplan.
      </p>

      <a
        className="ig-externer-link"
        href="https://content-generator-cloud.vercel.app"
        target="_blank"
        rel="noopener noreferrer"
      >
        Promo-Generator öffnen →
      </a>

      <Schalter
        start={config?.enabled ?? true}
        wartend={wartend}
        rabattStart={config?.rabattProzent ?? 25}
        gueltigTageStart={config?.gueltigTage ?? 7}
      />

      {env.vapidPublicKey && <PushEinrichten vapidPublicKey={env.vapidPublicKey} />}

      {fehlerhafte.length > 0 && (
        <div className="ig-fehlerkasten">
          <strong>
            {fehlerhafte.length} {fehlerhafte.length === 1 ? "Kommentar" : "Kommentare"} mit Fehler
          </strong>
          <ul>
            {fehlerhafte.slice(0, 5).map((z) => (
              <li key={z.id}>
                {z.text.slice(0, 40)} — {z.hinweis?.slice(0, 160)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="stats-row">
        <div className="stat-card">
          <div className="value">{heutige.length}</div>
          <div className="label">Kommentare heute</div>
        </div>
        <div className="stat-card">
          <div className="value">{verarbeitet.length}</div>
          <div className="label">Codes in {TAGE} Tagen</div>
        </div>
        <div className="stat-card">
          <div className="value">{dmQuote === null ? "–" : `${dmQuote}%`}</div>
          <div className="label">DM angenommen</div>
        </div>
        <div className="stat-card">
          <div className="value">
            {mittlereDauer === null ? "–" : `${Math.round(mittlereDauer)}s`}
          </div>
          <div className="label">Bis erledigt (Median)</div>
        </div>
        <div className="stat-card">
          <div className="value">{gesamtCodes}</div>
          <div className="label">Codes insgesamt</div>
        </div>
        <div className="stat-card">
          <div className="value">
            {gesamtEingeloest}
            {gesamtCodes > 0 && (
              <span className="ig-schwach"> ({Math.round((gesamtEingeloest / gesamtCodes) * 100)}%)</span>
            )}
          </div>
          <div className="label">Codes eingelöst</div>
        </div>
        <div className="stat-card">
          <div className="value">{gesamtNachgefasst}</div>
          <div className="label">Nachgefasst</div>
        </div>
        <div className="stat-card">
          <div className="value">{gesamtWiederversandt}</div>
          <div className="label">Code erneut geschickt</div>
        </div>
        <div className="stat-card">
          <div className="value">
            {gesamtOptinBeantwortet}
            {gesamtWartetAufOptin > 0 && (
              <span className="ig-schwach"> ({gesamtWartetAufOptin} offen)</span>
            )}
          </div>
          <div className="label">Opt-in beantwortet</div>
        </div>
      </div>

      <h2 className="abschnitt-titel">Verlauf</h2>
      <div className="ig-verlauf">
        {verlauf.map(({ schluessel, anzahl }) => (
          <div className="ig-balken" key={schluessel} title={`${datumLesbar(schluessel)}: ${anzahl}`}>
            <div
              className="ig-balken-fuellung"
              style={{ height: `${hoechstwert ? (anzahl / hoechstwert) * 100 : 0}%` }}
            />
            <div className="ig-balken-tag">{schluessel.slice(8)}</div>
          </div>
        ))}
      </div>

      <h2 className="abschnitt-titel">Pro Tag</h2>
      {proTag.size === 0 ? (
        <p className="empty-state">Noch keine Kommentare eingegangen.</p>
      ) : (
        <table className="ig-tabelle">
          <thead>
            <tr>
              <th>Tag</th>
              <th>Kommentare</th>
              <th>Codes</th>
              <th>DMs</th>
              <th>Nachgefasst</th>
              <th>Eingelöst</th>
              <th>Übersprungen</th>
            </tr>
          </thead>
          <tbody>
            {[...proTag.entries()]
              .sort((a, b) => b[0].localeCompare(a[0]))
              .map(([tag, eintraege]) => (
                <tr key={tag}>
                  <td>{datumLesbar(tag)}</td>
                  <td>{eintraege.length}</td>
                  <td>{eintraege.filter((z) => z.couponCode).length}</td>
                  <td>{eintraege.filter((z) => z.dmGesendet).length}</td>
                  <td>{eintraege.filter((z) => z.nachgefasstAm).length}</td>
                  <td>{eintraege.filter((z) => z.codeEingeloestAm).length}</td>
                  <td className="ig-schwach">
                    {eintraege.filter((z) => z.status === "uebersprungen").length}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      )}

      <h2 className="abschnitt-titel">Promo-Reels</h2>
      {aktiveMedien.length === 0 ? (
        <p className="empty-state">
          Noch kein Reel als Promo-Reel erkannt. Das passiert beim ersten Kommentar darunter.
        </p>
      ) : (
        <div className="ig-reels">
          {aktiveMedien
            .map((media) => ({ media, eintraege: proReel.get(media.id) ?? [] }))
            .sort((a, b) => b.eintraege.length - a.eintraege.length)
            .map(({ media, eintraege }) => (
              <div className="ig-reel" key={media.id}>
                <div className="ig-reel-kopf">
                  <span className="tag">{spracheDesReels(media).toUpperCase()}</span>
                  {media.permalink ? (
                    <a href={media.permalink} target="_blank" rel="noreferrer">
                      Reel öffnen ↗
                    </a>
                  ) : (
                    <span className="ig-schwach">{media.id}</span>
                  )}
                </div>
                <div className="ig-reel-caption">{media.caption.split("\n")[0].slice(0, 120)}</div>
                {media.analyseHinweis && (
                  <div className="ig-schwach">Erkennung: {media.analyseHinweis}</div>
                )}
                <div className="ig-schwach">
                  {eintraege.length} Kommentare · {eintraege.filter((z) => z.couponCode).length}{" "}
                  Codes · {eintraege.filter((z) => z.dmGesendet).length} DMs
                </div>
                <Uebersteuerung
                  mediaId={media.id}
                  ueberschreibung={media.ueberschreibung}
                  automatischErkannt={media.istAktion}
                />
                <KommentarListe eintraege={sichtbareProReel.get(media.id) ?? []} />
              </div>
            ))}
        </div>
      )}

      {andereMedien.length > 0 && (
        <>
          <h2 className="abschnitt-titel">Andere zuletzt gesehene Reels</h2>
          <p className="subtitle">
            Diese Reels wurden nicht als Promo-Reel erkannt. Gehört eines doch dazu, lässt es sich
            hier von Hand nachtragen.
          </p>
          <div className="ig-reels">
            {andereMedien.map((media) => (
              <div className="ig-reel" key={media.id}>
                <div className="ig-reel-kopf">
                  <span className="tag">{spracheDesReels(media).toUpperCase()}</span>
                  {media.permalink ? (
                    <a href={media.permalink} target="_blank" rel="noreferrer">
                      Reel öffnen ↗
                    </a>
                  ) : (
                    <span className="ig-schwach">{media.id}</span>
                  )}
                </div>
                <div className="ig-reel-caption">{media.caption.split("\n")[0].slice(0, 120)}</div>
                {media.analyseHinweis && (
                  <div className="ig-schwach">Erkennung: {media.analyseHinweis}</div>
                )}
                <Uebersteuerung
                  mediaId={media.id}
                  ueberschreibung={media.ueberschreibung}
                  automatischErkannt={media.istAktion}
                />
                <KommentarListe eintraege={sichtbareProReel.get(media.id) ?? []} />
              </div>
            ))}
          </div>
        </>
      )}

      {gruende.size > 0 && (
        <>
          <h2 className="abschnitt-titel">Warum übersprungen wurde</h2>
          <ul className="ig-gruende">
            {[...gruende.entries()]
              .sort((a, b) => b[1] - a[1])
              .map(([grund, anzahl]) => (
                <li key={grund}>
                  <strong>{anzahl}×</strong> {grund}
                </li>
              ))}
          </ul>
        </>
      )}

      <h2 className="abschnitt-titel">Interaktions-Kampagne</h2>
      <p className="subtitle">
        Wer ein Interaktions-Reel per DM teilt und dem Konto folgt, bekommt einen{" "}
        {interaktionCfg?.rabattProzent ?? 25}%-Code, der{" "}
        {interaktionCfg?.gueltigStunden ?? 24} Stunden gilt.
      </p>

      <InteraktionSchalter
        start={interaktionCfg?.enabled ?? true}
        rabattStart={interaktionCfg?.rabattProzent ?? 25}
        stundenStart={interaktionCfg?.gueltigStunden ?? 24}
      />

      {interaktionTeilnahmen.length === 0 ? (
        <p className="empty-state">Noch keine Interaktions-Teilnahmen.</p>
      ) : (
        <table className="ig-tabelle">
          <thead>
            <tr>
              <th>Zeit</th>
              <th>Name</th>
              <th>Status</th>
              <th>Code</th>
              <th>Eingelöst</th>
              <th>Hinweis</th>
            </tr>
          </thead>
          <tbody>
            {interaktionTeilnahmen.map((t) => (
              <tr key={t.id} className={t.status === "fehler" ? "ig-zeile-fehler" : ""}>
                <td className="ig-schwach">{zeitLesbar(t.createdAt)}</td>
                <td>{t.name ?? <span className="ig-schwach">{t.igScopedId.slice(0, 10)}…</span>}</td>
                <td>
                  <span
                    className={
                      t.status === "code_gesendet"
                        ? "ig-status-ok"
                        : t.status === "fehler"
                          ? "ig-status-fehler"
                          : "ig-status-offen"
                    }
                  >
                    {t.status}
                  </span>
                </td>
                <td>{t.code ? <code>{t.code}</code> : "—"}</td>
                <td>{t.codeEingeloestAm ? "✅ " + zeitLesbar(t.codeEingeloestAm) : "—"}</td>
                <td className="ig-schwach">{t.hinweis?.slice(0, 80) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className="abschnitt-titel">Backflip-Warteliste</h2>
      <p className="subtitle">
        Wer „Backflip“ unter ein Video kommentiert und uns das Video per DM schickt, bekommt den
        Link zur Warteliste:{" "}
        <a href={BACKFLIP_LINK} target="_blank" rel="noreferrer">
          {BACKFLIP_LINK}
        </a>
      </p>

      <BackflipSchalter start={backflipCfg?.enabled ?? true} />

      <p className="ig-schwach">
        {backflipGesendet} Links verschickt · {backflipFehler} Fehler · {backflipKommentare}{" "}
        Kommentare mit „Backflip“ insgesamt
      </p>

      {backflipTeilnahmen.length === 0 ? (
        <p className="empty-state">Noch niemand hat den Link zur Warteliste bekommen.</p>
      ) : (
        <table className="ig-tabelle">
          <thead>
            <tr>
              <th>Zeit</th>
              <th>Name</th>
              <th>Kommentar</th>
              <th>Status</th>
              <th>Hinweis</th>
            </tr>
          </thead>
          <tbody>
            {backflipTeilnahmen.map((t) => (
              <tr key={t.id} className={t.status === "fehler" ? "ig-zeile-fehler" : ""}>
                <td className="ig-schwach">{zeitLesbar(t.createdAt)}</td>
                <td>{t.name ?? <span className="ig-schwach">{t.igScopedId.slice(0, 10)}…</span>}</td>
                <td className="ig-schwach">{t.kommentar?.slice(0, 60) ?? "—"}</td>
                <td>
                  <span className={t.status === "link_gesendet" ? "ig-status-ok" : "ig-status-fehler"}>
                    {t.status === "link_gesendet" ? "Link gesendet" : t.status}
                  </span>
                </td>
                <td className="ig-schwach">{t.hinweis?.slice(0, 80) ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
