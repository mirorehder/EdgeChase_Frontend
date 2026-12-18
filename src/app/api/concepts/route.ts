import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { analyzeConcept } from "@/lib/gemini";
import {
  assembleUpload,
  bucketFromServeUrl,
  deleteUpload,
  deleteUploadParts,
  fetchUpload,
  storeReference,
} from "@/lib/renderStage";
import { istBerechtigt } from "@/lib/ingestAuth";
import { trackFromRequest, trackFromValue } from "@/lib/trackParam";
import { basisSparte, trackBeschreibung, type Track } from "@/lib/trackClient";
import { logActivity } from "@/lib/activity";
import { env } from "@/lib/env";
import { audioIdAus, soundEingabePruefen } from "@/lib/sound";

// Herunterladen aus dem Zwischenspeicher plus Gemini-Auswertung.
export const maxDuration = 180;
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const concepts = await prisma.concept.findMany({
    where: { track: trackFromRequest(request) },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return NextResponse.json({ concepts });
}

export async function POST(request: NextRequest) {
  if (!istBerechtigt(request)) {
    return NextResponse.json({ error: "Nicht berechtigt." }, { status: 401 });
  }

  let bucket: string | null = null;
  let key: string | null = null;
  let uploadId: string | null = null;
  let parts = 0;

  try {
    const body = (await request.json()) as {
      key?: string;
      uploadId?: string;
      parts?: number;
      mimeType?: string;
      sourceUrl?: string;
      track?: string;
      // Beim Upload direkt mitgegeben (vor der Videoauswahl im Dashboard):
      // der Instagram-Sound-Link und die Bestätigung, dass der erste Teil des
      // Videos 1:1 aus der Vorlage übernommen wird.
      soundUrl?: string;
      takeoverFirst?: boolean;
      // Manuelles Konzept ohne Video:
      manual?: boolean;
      title?: string;
      hookText?: string;
      description?: string;
      caption?: string;
      /** Nur Serien: mit welcher Zahl die Serie startet (Standard 1). */
      counterStart?: number;
    };
    const track = trackFromValue(body.track);
    // Nur in den Reels-Sparten sinnvoll; im Promo-Generator bleibt Fremdmaterial
    // ganz aussen vor.
    const takeoverFirst = body.takeoverFirst === true && basisSparte(track) !== "promo";

    // Manuell angelegtes Konzept: kein Video, kein Rendern, kein Gemini - nur
    // der eingegebene Hook-Text und eine kurze Beschreibung. Steht bewusst vor
    // der Video-Logik, damit es ganz ohne Render-Infrastruktur (Remotion/S3)
    // funktioniert.
    const hookText = (body.hookText ?? "").trim();
    if (body.manual || (hookText && !body.uploadId && !body.key)) {
      // Ein Konzept ohne Text ist erlaubt (Videos ganz ohne eingeblendeten Text);
      // nur Serien brauchen den Text mit dem Zaehler {n}.
      if (!hookText && trackBeschreibung(track).zaehler) {
        return NextResponse.json({ error: "Serien brauchen einen Text mit dem Platzhalter {n}." }, { status: 400 });
      }
      return await manuellesKonzept(
        track,
        body.title,
        hookText,
        body.description,
        body.caption,
        body.counterStart,
      );
    }

    // Zwei Herkuenfte: aus dem Dashboard kommt die Datei in Stuecken durch die
    // eigene Anwendung, aus einem Kurzbefehl als ein Stueck ueber eine
    // befristete S3-Adresse. Der Bucket wird erst hier bestimmt (der manuelle
    // Weg oben braucht ihn nicht).
    bucket = bucketFromServeUrl(env.remotionServeUrl);
    let buffer: Buffer;
    if (body.uploadId && body.parts) {
      uploadId = body.uploadId;
      parts = body.parts;
      await logActivity(`Referenzvideo empfangen (${parts} Teile), wird ausgewertet ...`);
      buffer = await assembleUpload(bucket, uploadId, parts);
    } else if (body.key) {
      key = body.key;
      await logActivity("Referenzvideo empfangen, wird ausgewertet ...");
      buffer = await fetchUpload(bucket, key);
    } else {
      return NextResponse.json({ error: "Kein Video angegeben." }, { status: 400 });
    }

    // Sparte durchreichen: fuer "promo" wird der extrahierte Hook-Text sinnge-
    // maess ins Deutsche uebersetzt, damit spaeter erzeugte Videos die
    // Bildunterschrift in derselben Sprache tragen. Andere Sparten uebernehmen
    // den Text wie bisher wortwoertlich.
    const analysis = await analyzeConcept(buffer, erlaubterTyp(body.mimeType), track, takeoverFirst);

    // Braucht das Konzept Fremdmaterial? Nur dann behalten wir das (kurze)
    // Referenzvideo - sonst wird es wie bisher sofort verworfen. Der Promo-
    // Generator bleibt bewusst aussen vor (er baut nicht über composeViralVideo).
    // Bei bestätigter Übernahme (takeoverFirst) ist das ohnehin erzwungen.
    const brauchtReferenz = basisSparte(track) !== "promo" && analysis.textPhases.some((p) => p.useReference);

    // Beim Upload mitgegebener Sound: die audio_id aus dem Link lesen und als
    // "offen" hinterlegen - genau wie der Sound-Knopf am Konzept, nur eben schon
    // hier. Ein unbrauchbarer Link soll den Upload NICHT scheitern lassen: dann
    // wird er übersprungen und vermerkt, das Video ist wichtiger.
    const soundEingabe = (body.soundUrl ?? "").trim();
    let soundFelder: { soundUrl: string; soundAudioId: string; soundStatus: string } | null = null;
    if (soundEingabe) {
      const gelesen = soundEingabePruefen(soundEingabe);
      if (!gelesen.fehler && gelesen.audioId && audioIdAus(gelesen.audioId)) {
        soundFelder = { soundUrl: soundEingabe, soundAudioId: gelesen.audioId, soundStatus: "offen" };
      }
    }

    const concept = await prisma.concept.create({
      data: {
        title: analysis.title,
        track,
        sourceUrl: body.sourceUrl?.trim() || null,
        hookText: analysis.hookText,
        textPhases: analysis.textPhases as unknown as object,
        textStyle: analysis.textStyle,
        clipCount: analysis.clipCount,
        totalSeconds: analysis.totalSeconds,
        secondsPerScene: analysis.secondsPerScene,
        theme: analysis.theme || null,
        notes: analysis.notes || null,
        // Bestätigte Übernahme = Fremdmaterial ausdrücklich an.
        foreignMode: takeoverFirst ? "an" : "auto",
        ...(soundFelder ?? {}),
      },
    });

    if (soundEingabe && !soundFelder) {
      await logActivity(
        `Sound-Link zum Konzept "${concept.title}" war nicht lesbar und wurde übersprungen - ` +
          "über den Sound-Knopf am Konzept nachtragen.",
        { level: "error", track },
      );
    }

    // Das Referenzvideo am Konzept ablegen und die Adresse nachtragen. Nur bei
    // Fremdmaterial und nur, wenn der Render-Speicher eingerichtet ist -
    // scheitert die Ablage, bleibt das Konzept trotzdem bestehen (dann eben
    // ohne den 1:1-Ausschnitt, statt gar keinem Konzept).
    if (brauchtReferenz && bucket) {
      try {
        const referenceVideoUrl = await storeReference(bucket, concept.id, buffer);
        await prisma.concept.update({
          where: { id: concept.id },
          data: { referenceVideoUrl },
        });
        concept.referenceVideoUrl = referenceVideoUrl;
        await logActivity(
          `Referenzvideo für "${concept.title}" behalten - ` +
            `${analysis.textPhases.filter((p) => p.useReference).length} Phase(n) übernehmen einen Ausschnitt 1:1.`,
          { track },
        );
      } catch (err) {
        await logActivity(
          `Referenzvideo für "${concept.title}" konnte nicht behalten werden: ` +
            `${err instanceof Error ? err.message : String(err)}. Das Konzept nutzt vorerst nur eigene Clips.`,
          { level: "error", track },
        );
      }
    }

    await logActivity(
      `Konzept gespeichert: "${concept.title}" - ${concept.clipCount} Einstellungen, ` +
        `${concept.totalSeconds}s, Stil ${concept.textStyle}, ` +
        `${analysis.textPhases.length} Textphase(n).`,
      { track },
    );

    return NextResponse.json(concept);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logActivity(`Referenzvideo konnte nicht ausgewertet werden: ${message}`, { level: "error" });
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    // Fremdes Material wird nicht vorgehalten - nur die abgeleiteten Merkmale.
    // (bucket ist nur im Video-Weg gesetzt.)
    if (bucket && key) await deleteUpload(bucket, key).catch(() => {});
    if (bucket && uploadId) await deleteUploadParts(bucket, uploadId, parts);
  }
}

/**
 * Legt ein Konzept von Hand an - ohne Video. Der Hook-Text ist der Text des
 * Konzepts, die Beschreibung wird zur Regieanweisung (steuert später die
 * Clipauswahl, steht nicht im Bild). Länge und Anzahl bekommen sinnvolle
 * Vorgaben, die sich am Konzept jederzeit ändern lassen - so sieht es aus wie
 * jedes andere Konzept.
 */
async function manuellesKonzept(
  track: Track,
  titel: string | undefined,
  hookText: string,
  beschreibung: string | undefined,
  caption?: string,
  counterStart?: number,
) {
  const serie = trackBeschreibung(track).zaehler;
  if (serie && !/\{n\}/i.test(hookText)) {
    return NextResponse.json(
      { error: "Der Text braucht den Platzhalter {n} - dort setzt der Zähler die Zahl ein, z. B. „Day {n} of posting until Red Bull contacts me“." },
      { status: 400 },
    );
  }
  const clipCount = 4;
  const totalSeconds = 12;
  const title =
    (titel ?? "").trim() ||
    hookText.split("\n")[0].slice(0, 60) ||
    (beschreibung ?? "").trim().slice(0, 60) ||
    "Neues Konzept";
  const concept = await prisma.concept.create({
    data: {
      title,
      track,
      sourceUrl: null,
      hookText,
      textPhases: [
        { text: hookText, seconds: totalSeconds, role: "plain", sceneHint: "" },
      ] as unknown as object,
      textStyle: "reference",
      clipCount,
      totalSeconds,
      secondsPerScene: totalSeconds / clipCount,
      theme: (beschreibung ?? "").trim() || null,
      postCaption: (caption ?? "").trim() || null,
      ...(serie
        ? { counterNext: Math.max(1, Math.round(Number(counterStart) || 1)), serieAktiv: true }
        : {}),
      notes: null,
    },
  });
  await logActivity(`Konzept manuell erstellt: "${concept.title}".`, { track });
  return NextResponse.json(concept);
}

/** Gemini nimmt nur bekannte Videoformate an; alles andere gilt als MP4. */
function erlaubterTyp(mimeType: string | undefined): string {
  const erlaubt = [
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/mpeg",
    "video/x-m4v",
    "video/3gpp",
  ];
  const wert = (mimeType ?? "").toLowerCase().split(";")[0].trim();
  return erlaubt.includes(wert) ? wert : "video/mp4";
}
