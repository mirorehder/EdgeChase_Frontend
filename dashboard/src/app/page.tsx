import { berechneKennzahlen } from "@/lib/aggregat";
import { ladeUebersicht, type Ampel } from "@/lib/daten";
import { KONTO_NAME, kontoFuerSparte } from "@/lib/instagram";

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
  const kz = u.verbunden && !u.fehlermeldung ? await berechneKennzahlen(u.posts30) : null;
  const zahl = (n: number | null | undefined) =>
    n === null || n === undefined ? "—" : new Intl.NumberFormat("de-CH").format(n);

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

          <h2>Aufrufe pro Sparte (Instagram)</h2>
          {kz?.konten.map((k) =>
            !k.tokenVorhanden ? (
              <p key={k.konto} className="warn">
                {KONTO_NAME[k.konto]}: kein Zugang hinterlegt. Im Vercel-Projekt die Variable{" "}
                <code>{k.konto === "edgechase" ? "IG_TOKEN_EDGECHASE" : "IG_TOKEN_DOCMEIRO"}</code> setzen.
              </p>
            ) : k.fehler ? (
              <p key={k.konto} className="warn">
                {KONTO_NAME[k.konto]}: Instagram meldet einen Fehler: {k.fehler}
              </p>
            ) : k.insightsFehler ? (
              <p key={k.konto} className="warn">
                {KONTO_NAME[k.konto]}: Aufrufe nicht lesbar, Instagram meldet: {k.insightsFehler}. Likes und Kommentare
                funktionieren. Meist fehlt dem Token die Berechtigung <code>instagram_manage_insights</code>.
              </p>
            ) : null,
          )}
          <div className="tabelle">
            <table>
              <thead>
                <tr>
                  <th>Sparte</th>
                  <th>Konto</th>
                  <th>Videos (30 T.)</th>
                  <th>Aufrufe 7 T.</th>
                  <th>Aufrufe 30 T.</th>
                  <th>Ø pro Video</th>
                  <th>Likes</th>
                  <th>Kommentare</th>
                  <th>Bestes Video</th>
                </tr>
              </thead>
              <tbody>
                {u.sparten
                  .filter((s) => kz?.proSparte.has(s.key))
                  .map((s) => {
                    const z = kz!.proSparte.get(s.key)!;
                    const beste = z.top[0];
                    return (
                      <tr key={s.key}>
                        <td>
                          <strong>{s.name}</strong>
                        </td>
                        <td>{KONTO_NAME[kontoFuerSparte(s.key)]}</td>
                        <td className="zahl">{z.videos30}</td>
                        <td className="zahl">{z.mitAufrufen ? zahl(z.views7) : "—"}</td>
                        <td className="zahl">{z.mitAufrufen ? zahl(z.views30) : "—"}</td>
                        <td className="zahl">{z.mitAufrufen ? zahl(Math.round(z.views30 / z.mitAufrufen)) : "—"}</td>
                        <td className="zahl">{z.ausgelesen ? zahl(z.likes30) : "—"}</td>
                        <td className="zahl">{z.ausgelesen ? zahl(z.kommentare30) : "—"}</td>
                        <td className="text">
                          {beste ? (
                            <>
                              {beste.permalink ? (
                                <a href={beste.permalink} target="_blank" rel="noreferrer">
                                  {zahl(beste.views)} Aufrufe
                                </a>
                              ) : (
                                `${zahl(beste.views)} Aufrufe`
                              )}{" "}
                              <span className="klein">{beste.titel.slice(0, 50)}</span>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
          <p className="klein">
            Zahlen direkt von Instagram, 30 Minuten zwischengespeichert. „—“ heißt: keine Zahlen auslesbar (zum Beispiel
            Trial-Reels, die noch nicht öffentlich sind, oder fehlender Zugang). Ø pro Video rechnet nur die Videos mit
            auslesbaren Aufrufen.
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
                  <th>Aufrufe</th>
                  <th>Sound</th>
                  <th>Auslöser</th>
                </tr>
              </thead>
              <tbody>
                {u.posts.map((p, i) => (
                  <tr key={i}>
                    <td>{zeit(p.postedAt)}</td>
                    <td>{p.track}</td>
                    <td className="text">{p.titel}</td>
                    <td className="zahl">
                      {p.mediaId && kz?.proPost.get(p.mediaId)?.permalink ? (
                        <a href={kz.proPost.get(p.mediaId)!.permalink!} target="_blank" rel="noreferrer">
                          {zahl(kz.proPost.get(p.mediaId)?.views)}
                        </a>
                      ) : (
                        zahl(p.mediaId ? kz?.proPost.get(p.mediaId)?.views : null)
                      )}
                    </td>
                    <td className="text">{p.sound ?? "—"}</td>
                    <td>{p.origin}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2>Noch nicht angebunden</h2>
          <ul className="klein">
                        <li>Overground (eigene Datenbank)</li>
            <li>Gutschein-Automat: Kommentar-Fehler und Backflip-Warteliste (eigene Datenbank)</li>
          </ul>
        </>
      )}
    </main>
  );
}
