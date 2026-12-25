import type { BuilderSpec } from '../domain/modelBuilder';

/** The unfinished sketch of the Sketch to 3D page, remembered in this browser. */
export const SKETCH_DRAFT_KEY = 'pmc3d.v1.sketch';

/** Its 3D has been saved to a project (from the Model Builder): the page starts empty again. */
export function clearSketchDraft() {
  try {
    localStorage.removeItem(SKETCH_DRAFT_KEY);
  } catch {
    /* storage blocked: nothing was stored */
  }
}

/** The full form was opened from the sketch and is done: its values go back into the result that is shown there. */
export function returnSpecToSketch(spec: BuilderSpec): boolean {
  try {
    const d = JSON.parse(localStorage.getItem(SKETCH_DRAFT_KEY) ?? 'null') as { active: string | null; results: { id: string; spec: BuilderSpec }[] } | null;
    if (!d?.results.some((x) => x.id === d.active)) return false;
    localStorage.setItem(SKETCH_DRAFT_KEY, JSON.stringify({ ...d, results: d.results.map((x) => (x.id === d.active ? { ...x, spec } : x)) }));
    return true;
  } catch {
    return false;
  }
}
