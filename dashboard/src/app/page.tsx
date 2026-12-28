import { ladeUebersicht, type Ampel } from "@/lib/daten";

export const dynamic = "force-dynamic";

const ZONE = "Europe/Zurich";

function zeit(d: Date | null): string {
  if (!d) return "—";
  return new Intl.DateTimeFormat("de-CH", {
    timeZone: ZONE,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function vor(d: Date | null): string {
  if (!d) return "nie";
  const min = Math.round((Date.now() - d.getTime()) / 60_000);
  if (min < 60) return `vor ${min} Min.`;
  if (min < 48 * 60) return `vor ${Math.round(min / 60)} Std.`;
  return `vor ${Math.round(min / 1440)} Tagen`;
}

function schalter(wert: boolean | null) {
  if (wert === null) return <span className="aus">?</span>;
  return wert ? <span className="an">an</span> : <span className="aus">aus</span>;
}

const AMPEL: Record<Ampel, string> = { gruen: "●", gelb: "●", rot: "●", grau: "●" };

export default async function Seite() {
  const u = await ladeUebersicht();

  return (
    <main>
      <h1>Content-Dashboard</h1>
      <p className="klein">
        Nur lesen. Stand: {zeit(new Date())} (Schweizer Zeit). Tageslauf startet um 09:00 Schweizer Zeit,
        Nachhol-Läufe stündlich bis 17:00.
      </p>

      {!u.verbunden && (
        <p className="warn">
          Noch keine Datenbank verbunden. Im Vercel-Projekt fehlt die Datenbank (<code>DATABASE_URL</code> oder <code>CONTENT_DATABASE_URL</code>){" "}
          (siehe README im Ordner dashboard).
        </p>
      )}
      {u.fehlermeldung && <p className="warn">Abfrage fehlgeschlagen: {u.fehlermeldung}</p>}

      {u.verbunden && !u.fehlermeldung && (
        <>
          <h2>Sparten</h2>
          <div className="tabelle">
            <table>
              <thead>
                <tr>
                  <th></th>
                  <th>Sparte</th>
                  <th>Generator</th>
                  <th>Tageslauf</th>
                  <th>Direkt posten</th>
                  <th>Heute</th>
                  <th>7 Tage</th>
                  <th>30 Tage</th>
                  <th>Zuletzt gepostet</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {u.sparten.map((s) => (
                  <tr key={s.key}>
                    <td className={`ampel ${s.ampel}`}>{AMPEL[s.ampel]}</td>
                    <td>
                      <strong>{s.name}</strong>
                    </td>
                    <td>{s.generator}</td>
                    <td>{schalter(s.tageslauf)}</td>
                    <td>{schalter(s.direktPosten)}</td>
                    <td className="zahl">{s.heute}</td>
                    <td className="zahl">{s.tage7}</td>
                    <td className="zahl">{s.tage30}</td>
                    <td>
                      {zeit(s.letzter)} <span className="klein">({vor(s.letzter)})</span>
                    </td>
                    <td>{s.hinweis}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="klein">
            „Heute“ zählt die letzten 24 Stunden. Promo und Promo Deutsch laufen über eine eigene Tageslauf-Einstellung,
            alle anderen über den Sparten-Zeitplan. Rot = fehlgeschlagene oder hängende Videos in den letzten 3 Tagen.
          </p>

          <h2>Fehler und Hänger</h2>
          {u.fehler.length === 0 ? (
            <p className="klein">Keine Fehler in den letzten Tagen.</p>
          ) : (
            <div className="tabelle">
              <table>
                <thead>
                  <tr>
                    <th>Zeit</th>
                    <th>Sparte</th>
                    <th>Quelle</th>
                    <th>Meldung</th>
                  </tr>
                </thead>
                <tbody>
                  {u.fehler.map((f, i) => (
                    <tr key={i}>
                      <td>{zeit(f.at)}</td>
                      <td>{f.track}</td>
                      <td>{f.quelle}</td>
                      <td className="text">{f.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h2>Gepostet pro Tag (14 Tage)</h2>
          <div className="tabelle">
            <table className="matrix">
              <thead>
                <tr>
                  <th>Sparte</th>
                  {u.matrix.tage.map((t) => (
                    <th key={t}>{t.slice(8)}.{t.slice(5, 7)}.</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {u.matrix.zeilen.map((z) => (
                  <tr key={z.key}>
                    <td>{z.name}</td>
                    {z.werte.map((w, i) => (
                      <td key={i} className={w > 0 ? "zahl treffer" : "zahl leer"}>
                        {w || "·"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Zuletzt gepostet</h2>
          <div className="tabelle">
            <table>
              <thead>
                <tr>
                  <th>Zeit</th>
                  <th>Sparte</th>
                  <th>Video</th>
                  <th>Sound</th>
                  <th>Auslöser</th>
                  <th>Instagram-ID</th>
                </tr>
              </thead>
              <tbody>
                {u.posts.map((p, i) => (
                  <tr key={i}>
                    <td>{zeit(p.postedAt)}</td>
                    <td>{p.track}</td>
                    <td className="text">{p.titel}</td>
                    <td className="text">{p.sound ?? "—"}</td>
                    <td>{p.origin}</td>
                    <td className="klein">{p.mediaId ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Noch nicht angebunden</h2>
          <ul className="klein">
            <li>Aufrufe, Likes und Kommentare pro Sparte (Instagram-Abruf, Stufe 2)</li>
            <li>Overground (eigene Datenbank)</li>
            <li>Gutschein-Automat: Kommentar-Fehler und Backflip-Warteliste (eigene Datenbank)</li>
          </ul>
        </>
      )}
    </main>
  );
}
