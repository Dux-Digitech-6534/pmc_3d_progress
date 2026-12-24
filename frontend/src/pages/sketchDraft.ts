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
