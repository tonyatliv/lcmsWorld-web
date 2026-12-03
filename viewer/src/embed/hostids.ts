// PLAN_EMBED 3.7: the host's annId <-> viewer Annotation mapping. The Annotation type
// does not change; the host keys live here, filled when `annotations` arrives (E5) and
// cleared when the file closes or the set is replaced.

import type { Annotation } from "../annotations/parse.ts";

const annById = new Map<string, Annotation>();
const idByAnn = new Map<Annotation, string>();

export function bindAnnotation(a: Annotation, annId: string): void {
  annById.set(annId, a);
  idByAnn.set(a, annId);
}

export function clearBoundAnnotations(): void {
  annById.clear();
  idByAnn.clear();
}

export function annotationForId(annId: string): Annotation | null {
  return annById.get(annId) ?? null;
}

export function idForAnnotation(a: Annotation): string | null {
  return idByAnn.get(a) ?? null;
}
