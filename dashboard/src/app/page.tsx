import { berechneKennzahlen } from "@/lib/aggregat";
import { ladeUebersicht, type Ampel } from "@/lib/daten";
import { KONTO_NAME, kontoFuerSparte, type Konto } from "@/lib/instagram";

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

const AMPEL_TEXT: Record<Ampel, string> = { gruen: "läuft", gelb: "prüfen", rot: "Problem", grau: "aus" };

export default async function Seite() {
  const u = await ladeUebersicht();
  const kz = u.verbunden && !u.fehlermeldung ? await berechneKennzahlen(u.posts30) : null;
  const zahl = (n: number | null | undefined) =>
    n === null || n === undefined ? "—" : new Intl.NumberFormat("de-CH").format(n);

  const ok = u.verbunden && !u.fehlermeldung;
  const aktiv = u.sparten.filter((s) => s.ampel !== "grau");
  const aus = u.sparten.filter((s) => s.ampel === "grau");
  const probleme = u.sparten.filter((s) => s.ampel === "rot").length;
  const gepostetHeute = u.sparten.reduce((a, s) => a + s.heute, 0);
  const views7 = kz ? [...kz.proSparte.values()].reduce((a, z) => a + z.views7, 0) : null;
  const instaHinweise = (kz?.konten ?? []).flatMap((k) =>
    !k.tokenVorhanden
      ? [`${KONTO_NAME[k.konto]}: kein Zugang hinterlegt (${k.konto === "edgechase" ? "IG_TOKEN_EDGECHASE" : "IG_TOKEN_DOCMEIRO"} im Vercel-Projekt setzen).`]
      : k.fehler
        ? [`${KONTO_NAME[k.konto]}: Instagram meldet einen Fehler: ${k.fehler}`]
        : k.insightsFehler
          ? [`${KONTO_NAME[k.konto]}: Aufrufe nicht lesbar (${k.insightsFehler}). Likes und Kommentare funktionieren. Meist fehlt dem Token die Berechtigung instagram_manage_insights.`]
          : [],
  );

  const karte = (s: (typeof u.sparten)[number]) => {
    const z = kz?.proSparte.get(s.key);
    const beste = z?.top[0];
    return (
      <div key={s.key} className={`karte ${s.ampel}`}>
        <div className="kopf">
          <span className={`punkt ${s.ampel}`} />
          <strong>{s.name}</strong>
          <span className={`chip ${s.ampel}`}>{AMPEL_TEXT[s.ampel]}</span>
        </div>
        <div className="hinweis">{s.ampel === "gruen" ? "" : s.hinweis}</div>
        <div className="schalter">
          <span>Tageslauf {schalter(s.tageslauf)}</span>
          <span>Direkt posten {schalter(s.direktPosten)}</span>
        </div>
        <div className="werte">
          <div>
            <b>{s.heute}</b>
            <span>heute</span>
          </div>
          <div>
            <b>{s.tage7}</b>
            <span>7 Tage</span>
          </div>
          <div>
            <b>{s.tage30}</b>
            <span>30 Tage</span>
          </div>
        </div>
        <div className="werte insta">
          <div>
            <b>{z && z.mitAufrufen ? zahl(z.views7) : "—"}</b>
            <span>Aufrufe 7 T.</span>
          </div>
          <div>
            <b>{z && z.mitAufrufen ? zahl(z.views30) : "—"}</b>
            <span>Aufrufe 30 T.</span>
          </div>
          <div>
            <b>{z && z.mitAufrufen ? zahl(Math.round(z.views30 / z.mitAufrufen)) : "—"}</b>
            <span>Ø pro Video</span>
          </div>
        </div>
        <div className="fuss">
          {z && z.ausgelesen ? (
            <>
              ♥ {zahl(z.likes30)} · 💬 {zahl(z.kommentare30)}
            </>
          ) : (
            "Likes / Kommentare: —"
          )}
          {beste && (
            <div>
              Bestes:{" "}
              {beste.permalink ? (
                <a href={beste.permalink} target="_blank" rel="noreferrer">
                  {zahl(beste.views)} Aufrufe
                </a>
              ) : (
                `${zahl(beste.views)} Aufrufe`
              )}
              {beste.titel && <span className="klein"> · {beste.titel.slice(0, 40)}</span>}
            </div>
          )}
          <div className="klein">Zuletzt: {zeit(s.letzter)} ({vor(s.letzter)})</div>
        </div>
      </div>
    );
  };

  const gruppe = (konto: Konto) => {
    const liste = aktiv.filter((s) => kontoFuerSparte(s.key) === konto);
    if (liste.length === 0) return null;
    return (
      <section key={konto}>
        <h2>{KONTO_NAME[konto]}</h2>
        <div className="raster">{liste.map(karte)}</div>
      </section>
    );
  };

  return (
    <main>
      <header>
        <h1>Content-Dashboard</h1>
        <p className="klein">
          Nur lesen · Stand {zeit(new Date())} (Schweizer Zeit) · Tageslauf 18:00 (Winterzeit), Nachhol-Läufe stündlich bis 00:00
        </p>
      </header>

      {!u.verbunden && (
        <p className="warn">
          Noch keine Datenbank verbunden. Im Vercel-Projekt fehlt die Datenbank (<code>DATABASE_URL</code> oder{" "}
          <code>CONTENT_DATABASE_URL</code>), siehe README im Ordner dashboard.
        </p>
      )}
      {u.fehlermeldung && <p className="warn">Abfrage fehlgeschlagen: {u.fehlermeldung}</p>}

      {ok && (
        <>
          <div className="kacheln">
            <div className="kachel">
              <b>
                {aktiv.length} <small>von {u.sparten.length}</small>
              </b>
              <span>Sparten aktiv</span>
            </div>
            <div className={`kachel ${probleme ? "rot" : "gruen"}`}>
              <b>{probleme}</b>
              <span>{probleme === 1 ? "Sparte mit Problem" : "Sparten mit Problem"}</span>
            </div>
            <div className="kachel">
              <b>{gepostetHeute}</b>
              <span>Posts, letzte 24 Std.</span>
            </div>
            <div className="kachel">
              <b>{views7 === null ? "—" : zahl(views7)}</b>
              <span>Aufrufe, 7 Tage</span>
            </div>
          </div>

          {u.fehler.length > 0 && (
            <div className="fehlerbox">
              <strong>Fehler und Hänger ({u.fehler.length})</strong>
              <ul>
                {u.fehler.slice(0, 5).map((f, i) => (
                  <li key={i}>
                    <span className="klein">
                      {zeit(f.at)} · {f.track} ·
                    </span>{" "}
                    {f.text}
                  </li>
                ))}
              </ul>
              {u.fehler.length > 5 && (
                <details>
                  <summary>Alle {u.fehler.length} anzeigen</summary>
                  <ul>
                    {u.fehler.slice(5).map((f, i) => (
                      <li key={i}>
                        <span className="klein">
                          {zeit(f.at)} · {f.track} ·
                        </span>{" "}
                        {f.text}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          {instaHinweise.map((t, i) => (
            <p key={i} className="warn">
              {t}
            </p>
          ))}

          {gruppe("edgechase")}
          {gruppe("docmeiro")}

          {aus.length > 0 && (
            <section>
              <h2>Ausgeschaltet</h2>
              <div className="ausliste">
                {aus.map((s) => (
                  <div key={s.key} className="ausreihe">
                    <span className="punkt grau" />
                    <strong>{s.name}</strong>
                    <span className="klein">
                      {KONTO_NAME[kontoFuerSparte(s.key)]} · zuletzt {s.letzter ? `${zeit(s.letzter)} (${vor(s.letzter)})` : "nie"}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2>Details</h2>
            <details>
              <summary>Gepostet pro Tag (14 Tage)</summary>
              <div className="tabelle">
                <table className="matrix">
                  <thead>
                    <tr>
                      <th>Sparte</th>
                      {u.matrix.tage.map((t) => (
                        <th key={t}>
                          {t.slice(8)}.{t.slice(5, 7)}.
                        </th>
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
            </details>
            <details>
              <summary>Zuletzt gepostet ({u.posts.length})</summary>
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
                    {u.posts.map((p, i) => {
                      const k = p.mediaId ? kz?.proPost.get(p.mediaId) : undefined;
                      return (
                        <tr key={i}>
                          <td>{zeit(p.postedAt)}</td>
                          <td>{p.track}</td>
                          <td className="text">{p.titel}</td>
                          <td className="zahl">
                            {k?.permalink ? (
                              <a href={k.permalink} target="_blank" rel="noreferrer">
                                {zahl(k.views)}
                              </a>
                            ) : (
                              zahl(k?.views)
                            )}
                          </td>
                          <td className="text">{p.sound ?? "—"}</td>
                          <td>{p.origin}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
            <p className="klein">
              Rot = fehlgeschlagene oder hängende Videos in den letzten 3 Tagen, gelb = Direkt posten aus oder lange nichts
              gepostet. Aufrufe direkt von Instagram, 30 Minuten zwischengespeichert; „—“ heißt: nicht auslesbar. Noch nicht
              angebunden: Overground und die Fehler des Gutschein-Automaten.
            </p>
          </section>
        </>
      )}
    </main>
  );
}
