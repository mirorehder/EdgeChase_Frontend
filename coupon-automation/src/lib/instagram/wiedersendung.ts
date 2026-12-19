import { GoogleGenAI } from "@google/genai";
import { prisma } from "../db";
import { env } from "../env";
import { formuliereDm } from "./antwort";
import { erstelleGutschein, pruefeGutschein } from "../wix/coupons";
import { sendeDirektNachricht, type EingehendeNachricht } from "./graph";
import { spracheDesReels } from "./namen";
import { GUTSCHEIN, holeAktiveGueltigTage, holeAktivenRabatt } from "./verarbeitung";

/**
 * Wenn jemand nach einem bereits verschickten Code fragt, den Code erneut
 * senden.
 *
 * Ein häufiger Fall: die Erst-DM ist in den Anfragen des privaten Postfachs
 * gelandet, die Person hat sie nie gesehen und schreibt uns nach. Statt einer
 * neuen manuellen Antwort schicken wir automatisch den Code nochmal - so, als
 * wäre nichts gewesen. Aus Sicht der Person ist das das, was sie erwartet.
 *
 * Vor jedem Versand fragen wir Wix, ob der Code noch gilt. Ein abgelaufener
 * Code wird nie als "noch gültig" verschickt: stattdessen gibt es genau einmal
 * einen frischen Ersatzcode. Ein bereits eingelöster Code löst keine Nachricht
 * aus.
 *
 * Strenge Bedingungen, damit hier keine Fremdmarketing entsteht:
 * - Der Absender muss uns früher schon einen Kommentar unter einem Aktions-Reel
 *   hinterlassen haben (dieselbe Instagram-scoped ID) und dafür einen Code
 *   bekommen haben.
 * - Die Nachricht muss inhaltlich nach dem Code fragen (Ki-Klassifikation).
 * - Höchstens einmal pro 24 Stunden je Person, damit ein "?" fünfmal
 *   hintereinander nicht fünf DMs auslöst.
 */

const MODELL = "gemini-3.1-flash-lite";
const KLASSIFIKATION_ZEITGRENZE_MS = 5000;

/**
 * Der Wiederversand für dieselbe Person soll nicht in schneller Folge
 * mehrfach ausgelöst werden. Ein Tag reicht: wenn jemand nach 24 Stunden
 * noch immer nichts findet, ist die Nachricht bei ihm auch zum zweiten Mal
 * nicht angekommen und ein zweiter Versuch schadet nicht.
 */
const ABKUEHLUNG_MS = 24 * 60 * 60 * 1000;

/**
 * Fragt die eingehende Nachricht nach einem Rabatt-Code?
 *
 * Absichtlich Ki statt Wortliste: Nachfragen kommen in vielen Formen und oft
 * ganz ohne das Wort "Code" ("hab nichts bekommen", "kannst mir das nochmal
 * schicken?"), während ein trivialer Volltextabgleich das Wort "Code" auch
 * in "Cool video" fände. Die Ki soll die Absicht lesen, nicht das Vokabular.
 */
async function fragtNachCode(text: string): Promise<boolean | null> {
  const anweisung = [
    `Fragt diese Instagram-DM nach einem Rabatt-Code, den die Person früher unter einem Reel angefordert hat, aber nie erhalten hat oder nicht mehr findet?`,
    ``,
    `Antworte NUR mit "ja" oder "nein".`,
    ``,
    `Beispiele:`,
    `- "hi wo ist mein code?" → ja`,
    `- "hab nichts bekommen" → ja`,
    `- "can you send my code again?" → ja`,
    `- "wo bleibt der rabatt" → ja`,
    `- "didn't get anything :(" → ja`,
    `- "hey wo ist das versprochene?" → ja`,
    `- "hey cool brand!" → nein`,
    `- "when's your next drop?" → nein`,
    `- "thanks for the code!" → nein`,
    `- "danke, hab ihn benutzt" → nein`,
    ``,
    `Nachricht: "${text.replace(/"/g, '\\"')}"`,
  ].join("\n");

  try {
    const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
    const antwort = await Promise.race([
      ai.models.generateContent({
        model: MODELL,
        contents: anweisung,
        config: { temperature: 0, maxOutputTokens: 10 },
      }),
      new Promise<never>((_, ablehnen) =>
        setTimeout(() => ablehnen(new Error("Zeitgrenze")), KLASSIFIKATION_ZEITGRENZE_MS),
      ),
    ]);
    const t = (antwort.text ?? "").trim().toLowerCase();
    if (t.startsWith("ja")) return true;
    if (t.startsWith("nein") || t.startsWith("no")) return false;
    return null;
  } catch {
    return null;
  }
}

export type WiedersendungErgebnis =
  | { ergebnis: "wiederversandt"; commentId: string; code: string }
  | { ergebnis: "code_nachgeliefert"; commentId: string; code: string }
  | { ergebnis: "schon_eingeloest"; commentId: string }
  | { ergebnis: "kein_gueltiger_code"; commentId: string }
  | { ergebnis: "kein_kommentar" }
  | { ergebnis: "kein_code_gefragt" }
  | { ergebnis: "abkuehlung"; commentId: string }
  | { ergebnis: "klassifikation_ausgefallen" }
  | { ergebnis: "fehler"; hinweis: string };

/**
 * Verarbeitet eine einzelne eingehende DM.
 *
 * Wird für jede Nachricht aus dem Webhook-Paket einmal aufgerufen - die
 * Entscheidungslogik steht komplett hier drin, damit die Webhook-Route
 * schlank bleibt und wir die Regel an einer Stelle nachvollziehen können.
 */
export async function verarbeiteEingehendeNachricht(
  nachricht: EingehendeNachricht,
): Promise<WiedersendungErgebnis> {
  // Bekannt? Der jüngste Kommentar dieser Instagram-scoped ID mit tatsächlich
  // vergebenem Code. Ohne Kommentar-Historie sind wir hier fertig - eine
  // unaufgeforderte DM wird nie automatisch beantwortet.
  const kommentar = await prisma.instagramComment.findFirst({
    where: {
      authorId: nachricht.senderId,
      couponCode: { not: null },
      couponId: { not: null },
      name: { not: null },
      status: "verarbeitet",
    },
    orderBy: { createdAt: "desc" },
  });

  if (!kommentar || !kommentar.couponCode || !kommentar.name) {
    return { ergebnis: "kein_kommentar" };
  }

  const rabatt = await holeAktivenRabatt();
  const gueltigTage = await holeAktiveGueltigTage();
  // Sprache des Reels, unter dem die Person kommentiert hat - damit die
  // Wiederversand-DM in derselben Sprache läuft wie die Erst-DM.
  const media = await prisma.instagramMedia.findUnique({
    where: { id: kommentar.mediaId },
    select: { sprache: true, caption: true },
  });
  const sprache = spracheDesReels(media);

  // ERSTER PFAD: Der Code wurde dieser Person noch nie zugestellt
  // (codeGesendetAm=null). Das trifft zwei Gruppen:
  // - Altfälle aus der Zeit der Zwei-Stufen-DM, die nie mit "JA" geantwortet
  //   haben, und
  // - Fälle, bei denen die Erst-Nachricht nicht rausging (die öffentliche
  //   Antwort bat dann um eine DM).
  // Jede eingehende Nachricht zählt hier als Anfrage - ohne Ki-Prüfung, die
  // Person hat ja von uns noch nichts bekommen. Es geht nie etwas raus, bevor
  // die Person selbst schreibt.
  if (kommentar.codeGesendetAm === null) {
    return liefereCode({
      kommentar: { ...kommentar, couponCode: kommentar.couponCode, name: kommentar.name },
      senderId: nachricht.senderId,
      rabatt,
      gueltigTage,
      sprache,
      erfolg: "code_nachgeliefert",
      zeitstempelFeld: "codeGesendetAm",
    });
  }

  // ZWEITER PFAD: Code wurde bereits ausgeliefert. Nachfragen ("wo ist mein
  // code?") werden hier bearbeitet - mit Ki-Klassifikation und
  // Abkühlungsfenster gegen Ketten schneller Wiederholung.
  if (
    kommentar.codeErneutGesendetAm &&
    Date.now() - kommentar.codeErneutGesendetAm.getTime() < ABKUEHLUNG_MS
  ) {
    return { ergebnis: "abkuehlung", commentId: kommentar.id };
  }

  const gefragt = await fragtNachCode(nachricht.text);
  if (gefragt === null) return { ergebnis: "klassifikation_ausgefallen" };
  if (gefragt === false) return { ergebnis: "kein_code_gefragt" };

  return liefereCode({
    kommentar: { ...kommentar, couponCode: kommentar.couponCode, name: kommentar.name },
    senderId: nachricht.senderId,
    rabatt,
    gueltigTage,
    sprache,
    erfolg: "wiederversandt",
    zeitstempelFeld: "codeErneutGesendetAm",
  });
}

/** Vermerk im Hinweisfeld, dass für diesen Kommentar schon ein Ersatzcode ausgegeben wurde. */
const ERSATZCODE_VERMERK = "Ersatzcode";

type Zeile = {
  id: string;
  mediaId: string;
  couponId: string | null;
  couponCode: string;
  name: string;
  hinweis: string | null;
};

/**
 * Schickt der Person ihren Code - den bestehenden, solange er gilt, sonst
 * (einmalig) einen neuen.
 *
 * Wix ist die Wahrheit: was in unserer Tabelle als Ablauf stehen könnte, ist
 * nur gerechnet. Deshalb wird bei jedem Versand der Stand live gelesen, und
 * der Ablauf in der Nachricht ist der echte.
 */
async function liefereCode(auftrag: {
  kommentar: Zeile;
  senderId: string;
  rabatt: number;
  gueltigTage: number;
  sprache: "de" | "en";
  erfolg: "code_nachgeliefert" | "wiederversandt";
  zeitstempelFeld: "codeGesendetAm" | "codeErneutGesendetAm";
}): Promise<WiedersendungErgebnis> {
  const { kommentar, senderId, rabatt, gueltigTage, sprache } = auftrag;

  try {
    if (!kommentar.couponId) return { ergebnis: "kein_gueltiger_code", commentId: kommentar.id };

    const stand = await pruefeGutschein(kommentar.couponId);

    // Schon eingelöst: die Person hat ihren Rabatt bekommen. Eine Nachricht
    // mit einem toten Code wäre das Falsche, ein neuer Code wäre ein
    // Geschenk. Also nichts.
    if (stand.nutzungen > 0) {
      await prisma.instagramComment.update({
        where: { id: kommentar.id },
        data: { codeEingeloestAm: new Date() },
      });
      return { ergebnis: "schon_eingeloest", commentId: kommentar.id };
    }

    let code = kommentar.couponCode;
    let gueltigBis = stand.ablauf;
    let neueDaten: { couponCode?: string; couponId?: string; hinweis?: string } = {};

    if (stand.abgelaufen || gueltigBis === null) {
      // Abgelaufen: genau ein Ersatzcode je Kommentar, danach ist Schluss.
      if (kommentar.hinweis?.includes(ERSATZCODE_VERMERK)) {
        return { ergebnis: "kein_gueltiger_code", commentId: kommentar.id };
      }

      const neu = await erstelleGutschein({
        code: kommentar.name,
        prozent: rabatt,
        gueltigTage,
        tag: GUTSCHEIN.tag,
      });
      code = neu.code;
      gueltigBis = neu.ablauf;
      neueDaten = {
        couponCode: neu.code,
        couponId: neu.id,
        hinweis: [kommentar.hinweis, `${ERSATZCODE_VERMERK} für abgelaufenen ${kommentar.couponCode}`]
          .filter(Boolean)
          .join(" | "),
      };
    }

    const text = formuliereDm(kommentar.name, code, rabatt, sprache, gueltigBis);
    await sendeDirektNachricht(senderId, text);

    await prisma.instagramComment.update({
      where: { id: kommentar.id },
      data: {
        ...neueDaten,
        [auftrag.zeitstempelFeld]: new Date(),
        // Auch im Pfad "Wo ist mein Code?" ist der Code jetzt zugestellt.
        ...(auftrag.zeitstempelFeld === "codeErneutGesendetAm" ? {} : { dmGesendet: true }),
      },
    });
    return { ergebnis: auftrag.erfolg, commentId: kommentar.id, code };
  } catch (fehler) {
    return {
      ergebnis: "fehler",
      hinweis: fehler instanceof Error ? fehler.message : String(fehler),
    };
  }
}
