import { GoogleGenAI } from "@google/genai";
import { env } from "../env";
import { MODELL, saeubern } from "./antwort";

/**
 * Die zwei Texte des Backflip-Ablaufs: die DM mit dem Link und die öffentliche
 * Antwort unter dem Kommentar.
 *
 * Beide werden jedes Mal neu formuliert, mit dem Vornamen, damit unter einem
 * Video nicht zehnmal derselbe Satz mit ausgetauschtem Namen steht - das sähe
 * nach Bot aus. Dasselbe Prinzip wie bei den Gutschein-Antworten (antwort.ts).
 *
 * Zwei Sicherungen, damit eine Ki-Panne nie dazu führt, dass jemand den Link
 * nicht bekommt: Jede Ki-Antwort wird geprüft (Link und Name vorhanden, nicht
 * zu lang), und fällt sie durch oder die Ki fällt aus, springt ein fester
 * Baustein aus einem kleinen Vorrat ein - auch der wechselt.
 */

/** Länger als das wird unter einem Video nicht mehr gelesen. */
const MAX_ZEICHEN_ANTWORT = 220;
const MAX_ZEICHEN_DM = 320;

function zufall<T>(liste: T[]): T {
  return liste[Math.floor(Math.random() * liste.length)];
}

/** Zählt, wie oft der Link im Text vorkommt (er muss genau einmal drinstehen). */
function anzahlLinks(text: string, link: string): number {
  return text.split(link).length - 1;
}

// ---------------------------------------------------------------------------
// DM mit dem Link
// ---------------------------------------------------------------------------

/** Feste Bausteine, falls die Ki nicht antwortet oder Unbrauchbares liefert. */
const DM_VORRAT: Array<(name: string | null, link: string) => string> = [
  (n, l) =>
    `${n ? `Hey ${n}!` : "Hey!"} 👋 Danke fürs Kommentieren. Hier ist der Link, um dich in die Backflip-Warteliste einzutragen: ${l}`,
  (n, l) =>
    `${n ? `Hi ${n}!` : "Hi!"} Schön, dass du dabei bist 🙌 Über diesen Link kommst du auf die Backflip-Warteliste: ${l}`,
  (n, l) => `${n ? `${n}, ` : ""}Backflip, nice! 🤸 Hier kannst du dich für die Warteliste eintragen: ${l}`,
  (n, l) =>
    `${n ? `Hey ${n}, ` : "Hey, "}danke dir! Hier geht's zur Backflip-Warteliste, einfach eintragen und fertig: ${l}`,
  (n, l) =>
    `${n ? `${n}, ` : ""}hier ist dein Link zur Backflip-Warteliste 🔥 Trag dich kurz ein: ${l}`,
];

/** Wechselnde Stilvorgabe, damit nicht jede Nachricht gleich anfängt. */
const DM_STILE = [
  "Beginne mit dem Vornamen (falls bekannt) und einer kurzen Freude.",
  "Beginne mit einem Dank fürs Kommentieren.",
  "Beginne mit einer kurzen, lockeren Reaktion auf das Wort Backflip.",
  "Nenne zuerst, dass es hier zur Warteliste geht, und danach den Link.",
  "Schreibe es besonders kurz, ein Satz genügt.",
];

/**
 * Die DM mit dem Link zur Warteliste, persönlich und jedes Mal etwas anders.
 *
 * Der Link steht unverändert und genau einmal im Text - ohne ihn wäre die
 * Nachricht nutzlos, deshalb wird das hart geprüft.
 */
export async function formuliereBackflipDmVariiert(
  name: string | null,
  link: string,
): Promise<string> {
  const anweisung = [
    `Du schreibst als Streetwear-Marke EdgeChase eine kurze private Instagram-Nachricht auf Deutsch.`,
    name
      ? `Die Person heisst ${name} und hat unter einem Video "Backflip" kommentiert.`
      : `Die Person hat unter einem Video "Backflip" kommentiert. Ihr Vorname ist unbekannt: sprich sie ohne Namen an.`,
    `Inhalt: Sie kann sich über den Link in die Backflip-Warteliste eintragen. Baue diesen Link genau einmal und unverändert ein: ${link}`,
    ``,
    `Vorgaben: locker und sympathisch, wie von einem Menschen getippt, der sich freut.`,
    `Höchstens zwei Sätze, höchstens ${MAX_ZEICHEN_DM} Zeichen. Höchstens ein Emoji. Keine Hashtags,`,
    `keine Anführungszeichen um die Nachricht. Nicht werblich, nicht wie eine Vorlage.`,
    `Mach keine Versprechen zu Preis, Termin oder Verfügbarkeit.`,
    name ? `Den Vornamen ${name} einbauen.` : ``,
    zufall(DM_STILE),
    ``,
    `Gib nur die Nachricht aus, sonst nichts.`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
    const antwort = await ai.models.generateContent({
      model: MODELL,
      contents: anweisung,
      config: { temperature: 1.2, maxOutputTokens: 200 },
    });
    const text = saeubern(antwort.text ?? "");

    const brauchbar =
      text.length > 0 &&
      text.length <= MAX_ZEICHEN_DM + link.length &&
      anzahlLinks(text, link) === 1 &&
      (!name || text.includes(name));
    if (brauchbar) return text;
  } catch {
    // Ki nicht erreichbar - der Vorrat übernimmt.
  }
  return zufall(DM_VORRAT)(name, link);
}

// ---------------------------------------------------------------------------
// Öffentliche Antwort unter dem Kommentar
// ---------------------------------------------------------------------------

/** Vorrat für die Antwort, wenn die DM rausging. Hinweis auf DMs und Anfragen. */
const ANTWORT_VORRAT: Array<(name: string | null) => string> = [
  (n) =>
    `Check deine DMs${n ? `, ${n}` : ""}! 📩 Wir haben dir den Link geschickt. Nichts zu sehen? Dann schau in die Nachrichtenanfragen.`,
  (n) =>
    `${n ? `${n}, ist` : "Ist"} bei dir in den DMs gelandet ✨ Falls nicht, lohnt ein Blick in deine Nachrichtenanfragen, dort versteckt Instagram neue Chats gern.`,
  (n) =>
    `Wir haben dir was per DM geschickt${n ? `, ${n}` : ""} 🤸 Schau in deine Inbox, und wenn dort nichts ist, in die Nachrichtenanfragen.`,
  (n) =>
    `${n ? `${n}, check` : "Check"} mal deine Inbox 🔥 Der Link zur Warteliste liegt in den DMs, sonst in den Nachrichtenanfragen.`,
];

/** Vorrat, wenn die DM NICHT rausging: der Link steht dann gleich im Kommentar. */
const ANTWORT_VORRAT_OHNE_DM: Array<(name: string | null, link: string) => string> = [
  (n, l) =>
    `${n ? `Hey ${n}, d` : "D"}eine DM ging leider nicht durch. Hier ist der Link zur Backflip-Warteliste: ${l} 🤸`,
  (n, l) =>
    `${n ? `${n}, wir` : "Wir"} konnten dir keine DM schicken. Hier kannst du dich trotzdem eintragen: ${l}`,
];

export type BackflipAntwortWunsch = {
  name: string | null;
  link: string;
  /** Zuletzt verschickte Antworten, damit sich die neue davon abhebt. */
  zuletzt: string[];
  /**
   * Ob die DM tatsächlich rausging. Wenn nicht, darf die Antwort nicht
   * behaupten, es liege etwas im Postfach - stattdessen steht der Link selbst
   * im Kommentar.
   */
  dmGelungen: boolean;
};

/**
 * Die öffentliche Antwort unter dem Kommentar: "schau in deine DMs".
 *
 * Wie bei den Gutscheinen enthält sie den Hinweis auf die Nachrichten-
 * anfragen, weil Instagram DMs von neuen Kontakten oft dort versteckt.
 */
export async function formuliereBackflipAntwort(wunsch: BackflipAntwortWunsch): Promise<string> {
  const { name, link } = wunsch;

  const person = name
    ? `Die Person heisst ${name}.`
    : `Der Vorname der Person ist unbekannt: nenne keinen Namen.`;

  const lage = wunsch.dmGelungen
    ? [
        `${person} Sie hat unter einem Video "Backflip" kommentiert und gerade per DM den Link zur Backflip-Warteliste von uns bekommen.`,
        ``,
        `Die Antwort muss auf Deutsch sein und beides enthalten:`,
        `1. den Hinweis, in die DMs (Inbox) zu schauen`,
        `2. den Hinweis, auch in den Nachrichtenanfragen zu schauen, weil Instagram DMs von neuen Kontakten oft dort versteckt`,
        `Den Link selbst NICHT in die Antwort schreiben.`,
      ]
    : [
        `${person} Sie hat unter einem Video "Backflip" kommentiert. Wir konnten ihr leider keine DM zustellen.`,
        ``,
        `Die Antwort muss auf Deutsch sein, kurz sagen, dass die DM nicht durchging, und den Link zur Backflip-Warteliste`,
        `genau einmal und unverändert enthalten: ${link}`,
        `Behaupte auf keinen Fall, es liege schon etwas im Postfach.`,
      ];

  const anweisung = [
    `Du schreibst als Streetwear-Marke EdgeChase eine kurze öffentliche Antwort auf einen Instagram-Kommentar.`,
    ...lage,
    ``,
    `Vorgaben: locker und sympathisch, wie von einem Menschen getippt, der sich freut.`,
    `Ein bis zwei Sätze, höchstens ${MAX_ZEICHEN_ANTWORT} Zeichen (der Link zählt nicht mit).`,
    name ? `Den Vornamen ${name} einbauen.` : ``,
    `Höchstens ein Emoji. Keine Anführungszeichen um die Antwort, keine Hashtags.`,
    `Nicht gestelzt, nicht werblich, nicht wie eine Support-Vorlage.`,
    ``,
    wunsch.zuletzt.length
      ? `Diese Antworten sind zuletzt rausgegangen. Formuliere deutlich anders - anderer Satzbau, anderer Einstieg, anderes Emoji:\n${wunsch.zuletzt.map((a) => `- ${a}`).join("\n")}`
      : ``,
    ``,
    `Gib nur die Antwort aus, sonst nichts.`,
  ]
    .filter(Boolean)
    .join("\n");

  const vorrat = () =>
    wunsch.dmGelungen
      ? zufall(ANTWORT_VORRAT)(name)
      : zufall(ANTWORT_VORRAT_OHNE_DM)(name, link);

  try {
    const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
    const antwort = await ai.models.generateContent({
      model: MODELL,
      contents: anweisung,
      // Hohe Temperatur ist hier erwünscht: die Abwechslung zwischen den
      // Antworten ist der ganze Zweck des Aufrufs.
      config: { temperature: 1.2, maxOutputTokens: 200 },
    });
    const text = saeubern(antwort.text ?? "");

    const ohneLink = text.split(link).join("");
    const brauchbar =
      text.length > 0 &&
      ohneLink.length <= MAX_ZEICHEN_ANTWORT &&
      (!name || text.includes(name)) &&
      (wunsch.dmGelungen ? anzahlLinks(text, link) === 0 : anzahlLinks(text, link) === 1);
    return brauchbar ? text : vorrat();
  } catch {
    return vorrat();
  }
}
