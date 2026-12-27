/**
 * Prüft die Sparte "Backflip Warteliste": registriert, eigene Clip-Bibliothek,
 * Ortstag Basel, Aufruf in der Caption.
 *
 *   npx tsx scripts/verify-backflip.ts
 */
import assert from "node:assert/strict";

process.env.GENERATOR_TRACKS = "";
delete process.env.IG_LOCATION_ID_BACKFLIP;

async function main() {
  const t = await import("../src/lib/trackClient");
  const p = await import("../src/lib/postAuto");

  assert.ok(t.isTrack("backflip"), "backflip ist eine Sparte");
  assert.equal(t.clipSparte("backflip"), "backflip", "eigene Clip-Bibliothek");
  assert.equal(t.bewertungsart("backflip"), "krassheit");
  assert.equal(t.trackBeschreibung("backflip").label, "Backflip Warteliste");
  assert.equal(t.trackBeschreibung("backflip").referenzUpload, false);
  assert.ok(t.erlaubteTrackKeys().includes("backflip"));

  // Ortstag: immer Basel, auch ohne Variable.
  assert.equal(p.ortstagFuer("backflip"), "108671032497097");
  process.env.IG_LOCATION_ID_BACKFLIP = "123";
  assert.equal(p.ortstagFuer("backflip"), "123");

  assert.match(p.BACKFLIP_AUFRUF, /Backflip/);
  console.log("verify-backflip: OK");
}
main().catch((e) => { console.error(e); process.exit(1); });
