import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  SerieHeuteSchonErzeugt,
  createJobFromSpec,
  createViralJobFromConcept,
  erzeugeSerienVideo,
} from "@/lib/pipeline";
import { basisSparte, type Track } from "@/lib/trackClient";
import { trackFromValue } from "@/lib/trackParam";
import { bereinigePlan } from "@/lib/konzeptClips";

export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  try {
    // Handversuch: der Nutzer wählt, ob das Video nach dem Render gleich gepostet
    // wird (?posten=1) oder nur erstellt (?posten=0). Ohne Angabe: nur erstellen.
    const postenParam = new URL(request.url).searchParams.get("posten");
    const posten = postenParam === "1";

    const concept = await prisma.concept.findUnique({ where: { id: params.id } });
    if (!concept) {
      return NextResponse.json({ error: "Konzept nicht gefunden." }, { status: 404 });
    }

    if (concept.archived) {
      return NextResponse.json(
        { error: "Das Konzept ist archiviert - erst wieder aktivieren." },
        { status: 409 },
      );
    }

    // Serie mit Tageszähler: das heutige Video (Zahl wird vergeben und
    // hochgezählt, höchstens eines je Tag). Rendern und Posten laufen danach
    // von selbst.
    if (concept.counterNext !== null) {
      try {
        const { jobId, zahl } = await erzeugeSerienVideo(concept.id, { origin: "manual", posten });
        // Gerendert wird vom Aufrufer (Dashboard-Knopf) über /process; danach
        // geht das Posten raus, wenn der Nutzer das gewählt hat.
        return NextResponse.json({ jobId, zahl });
      } catch (err) {
        if (err instanceof SerieHeuteSchonErzeugt) {
          return NextResponse.json({ error: err.message }, { status: 409 });
        }
        throw err;
      }
    }

    // Virale Edits gehen einen anderen Weg: dort liefert das Konzept nur den
    // Text, die Auswahl richtet sich nach den Höhepunkten der Parkour-Clips.
    if (basisSparte(trackFromValue(concept.track)) !== "promo") {
      return NextResponse.json({
        jobId: await createViralJobFromConcept(concept.id, { autoPost: posten }),
      });
    }

    const jobId = await createJobFromSpec(
      (concept.track as Track) ?? "promo",
      {
        hookText: concept.hookText,
        textStyle: concept.textStyle === "banner" ? "banner" : "reference",
        clipCount: concept.clipCount,
        // Die Vorlage kann laengere Einstellungen haben, als unsere Komposition
        // zulaesst; die Grenzen der Zusammenstellung gelten weiterhin.
        maxSecondsPerScene: Math.min(4, Math.max(1.5, concept.secondsPerScene)),
        themeHint: concept.theme ?? "",
        clipNames: [],
      },
      `Konzept „${concept.title}"`,
      posten,
      {
        conceptId: concept.id,
        ordnerIds: concept.ordnerIds,
        clipPlan: bereinigePlan(concept.clipPlan),
        postCaption: concept.postCaption,
      },
    );

    return NextResponse.json({ jobId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
