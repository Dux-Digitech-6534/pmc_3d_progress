// Model Builder: turns the values an engineer reads off a PDF / image drawing (grid, column and
// footing schedules, beam and slab sizes, levels, walls, door/window schedule) into a
// pmc-procedural-model v1 document. The result goes through the normal import pipeline
// (validation, revisions, register), so a built model behaves exactly like an imported JSON file.
//
// Inputs are in millimetres, like the drawings. Output geometry is in metres, Y up, ground = 0.
// Quantities: concrete (m3) and shuttering (m2) come from the geometry; reinforcement (kg) uses
// the kg-per-m3 rate entered for each element type until a bar bending schedule (BBS) is available.
// Brickwork (m3) and plaster (m2) are net of openings (and lintels for brickwork).

import { addMaterials, emptyMaterials, materialsFor, normErrors, withNormDefaults, type MaterialNorms, type MaterialQty } from './materials';
import { ELEMENT_TYPES, type ElementType, type ModelDocument, type WallOpening } from './types';

export interface ColumnType {
  code: string; // C1
  w: number; // mm, along X
  d: number; // mm, along Z
  footing: string; // footing code, e.g. F1
}

export interface FootingType {
  code: string; // F1
  w: number; // mm
  d: number; // mm
  t: number; // mm, footing thickness ("D" in the schedule)
}

export interface BeamSize {
  enabled: boolean;
  w: number; // mm
  h: number; // mm
}

export interface SteelRates {
  footing: number; // kg per m3
  column: number;
  beam: number; // also used for lintels
  slab: number; // also used for chhajjas
}

export type OpeningKind = 'door' | 'window' | 'ventilator';

/** One row of the door / window / ventilator schedule on the drawing (mm). */
export interface OpeningType {
  mark: string; // D, D1, W, V
  kind: OpeningKind;
  w: number;
  h: number;
  /** Sill height above floor (0 for doors), mm. */
  sill: number;
}

/** Where an opening sits: which wall, and how far along it. */
export interface OpeningPlacement {
  mark: string;
  /** Wall key, e.g. "X1Y1-X2Y1" (between those two grid points). */
  wall: string;
  /** Distance from the wall's first grid point to the opening centre, mm. null = centred in the wall. */
  offset: number | null;
}

/** What the Model Builder makes: a column-grid building, a boundary wall, or free elements. */
export type StructureKind = 'building' | 'boundary' | 'free' | 'rooms';

/**
 * What a space on the plan is: room = walls on every side (also kitchens, toilets, stairs, passages);
 * open = columns, beams and slab but no walls of its own (parking, porch, verandah, open hall);
 * balcony = a cantilever slab with a railing (upper floors); terrace = open to the sky, nothing is built.
 */
export type RoomKind = 'room' | 'open' | 'balcony' | 'terrace';
export const roomKind = (rm: Pick<Room, 'kind'>): RoomKind => rm.kind ?? 'room';

/** A room on the plan (mm): front-left corner from the building's front-left corner, width along X, depth along Y. */
export interface Room {
  name: string;
  kind?: RoomKind;
  x: number;
  y: number;
  w: number;
  d: number;
}

/** A door or window on the plan (mm): its centre (same origin as the rooms), size and sill. */
export interface RoomOpening {
  type: 'door' | 'window';
  x: number;
  y: number;
  width: number;
  height: number;
  sill: number;
  /**
   * The two spaces the opening joins, by room name ("outside" for an outside wall). When set, the
   * opening goes in the wall those two share, at the point of it nearest x / y.
   */
  between?: [string, string];
}

/** A floor above the ground floor (kind 'rooms'): its own rooms and doors / windows, same origin as the ground floor. */
export interface UpperFloor {
  name: string;
  /** Floor-to-floor height (mm): from the roof level of the floor below to this floor's roof level. */
  height: number;
  rooms: Room[];
  roomOpenings: RoomOpening[];
}

/**
 * One element of a free model (mm): centre on the plan (x from the left, y from the front /
 * bottom edge of the plan), bottom level z above ground (negative below), and its size: l along
 * plan X, w along plan Y, h height.
 */
export interface FreeElement {
  code: string;
  type: ElementType;
  x: number;
  y: number;
  z: number;
  l: number;
  w: number;
  h: number;
}

export interface BuilderSpec {
  /**
   * building (default): columns on an X × Y grid, beams, roof slab, walls between columns.
   * boundary: piers on a line (no Y spacing) or around a plot (outer grid points only), plinth
   * and top beams between neighbouring piers, wall panels, no slab.
   * free: the elements are listed one by one (freeElements) — for anything the templates do not fit.
   */
  kind?: StructureKind;
  /** The elements of a free model. */
  freeElements?: FreeElement[];
  /** kind 'rooms': the rooms and doors / windows read off the plan; walls, columns and beams follow from them. */
  rooms?: Room[];
  roomOpenings?: RoomOpening[];
  /** kind 'rooms': longest wall between two columns before one more column is put in (mm). */
  maxColumnSpan?: number;
  /** kind 'rooms': floors above the ground floor (G+1, G+2 …), bottom to top. */
  upperFloors?: UpperFloor[];
  /** kind 'rooms': parapet wall on the open edges of every roof (mm). */
  parapet?: { enabled: boolean; h: number; t: number };
  /** kind 'rooms': the stair cabin on the roof over the top floor's stair (on unless switched off). */
  mumty?: { enabled: boolean; h: number };
  /**
   * Elements added by hand on top of a building / boundary wall template (a wall, a footing …).
   * Same box format as a free model, with x / y measured from the model centre (mm).
   */
  extraElements?: FreeElement[];
  projectId: string;
  projectName: string;
  location?: string;
  modelId: string;
  modelName: string;
  revision: string;
  buildingName: string;
  /** Centre-to-centre spacing between grid lines, mm. X1→X2, X2→X3 … */
  xSpans: number[];
  /** Y1→Y2, Y2→Y3 … (shown as depth / Z in 3D) */
  ySpans: number[];
  columnTypes: ColumnType[];
  footingTypes: FootingType[];
  /** layout[yIndex][xIndex] = column type code at that grid point, or "" for none. */
  layout: string[][];
  /** Depth of footing bottom below ground level, mm. */
  foundationDepth: number;
  /** Top of roof beams / bottom of slab, mm above ground level. */
  roofLevel: number;
  plinthBeam: BeamSize;
  roofBeam: BeamSize;
  slab: { enabled: boolean; t: number; overhang: number };
  steel: SteelRates;
  /** Brick / block walls on grid lines, between column faces, from plinth top to roof beam bottom. */
  walls: { enabled: boolean; t: number; internal: boolean };
  openingTypes: OpeningType[];
  openings: OpeningPlacement[];
  /** RCC lintel over every opening: depth, and bearing into the wall on each side (mm). */
  lintel: { enabled: boolean; h: number; bearing: number };
  /** Chhajja (sunshade) projecting outside, over openings on outer walls (mm). */
  chhajja: { enabled: boolean; projection: number; t: number; overDoors: boolean };
  /** Names of the drawings the values were taken from (stored as provenance). */
  drawingRefs: string[];
  /**
   * Single elements the user removed by clicking them in the 3D preview, by element code
   * (beams "PB-…" / "RB-…", walls "W-…", lintels "L-…", chhajjas "CH-…"). Columns, footings,
   * doors / windows and the slab are removed through the layout, placements and slab switch.
   */
  omit?: string[];
  /**
   * Planned quantities typed in by hand, by element code and activity code (e.g.
   * { "F1-X1Y1": { REINF: 31.5 } }). They replace the calculated value; without an entry the
   * quantity is calculated ("Auto").
   */
  qtyOverride?: Record<string, Record<string, number>>;
  /** Material norms (per m³ concrete / brickwork, per m² plaster); standard values when not set. */
  materialNorms?: MaterialNorms;
}

/** What a generated element comes from in the spec, so a click in the 3D preview can edit it. */
export type ElementRef =
  | { kind: 'column' | 'footing'; xi: number; yi: number }
  | { kind: 'beam'; code: string; tag: 'PB' | 'RB' }
  | { kind: 'wall'; code: string; wall: string }
  | { kind: 'opening'; row: number }
  | { kind: 'lintel' | 'chhajja'; code: string; row: number }
  | { kind: 'slab' }
  | { kind: 'free'; index: number }
  | { kind: 'extra'; index: number }
  | { kind: 'gen'; code: string };

export interface BuildSummary {
  footings: number;
  columns: number;
  beams: number;
  slabs: number;
  walls: number;
  doors: number;
  windows: number;
  lintels: number;
  chhajjas: number;
  concrete: number;
  shuttering: number;
  steel: number;
  brickwork: number;
  plaster: number;
  /** Cement (bags), sand, aggregate, steel, bricks for the planned quantities. */
  materials?: MaterialQty;
}

export interface BuildResult {
  errors: string[];
  warnings: string[];
  document: ModelDocument | null;
  summary: BuildSummary | null;
  /** Element id → where it comes from in the spec. */
  refs: Record<string, ElementRef>;
  /** Element id → the calculated planned quantity per activity, before any typed-in value. */
  auto: Record<string, Record<string, number>>;
}

const RCC_TYPES: ElementType[] = ['footing', 'column', 'beam', 'slab', 'lintel', 'chhajja'];

/** The activities every built model has, and the element types each applies to. */
export const ACTIVITIES: { code: string; name: string; unit: 'kg' | 'm2' | 'm3' | 'nos'; appliesTo: ElementType[] }[] = [
  { code: 'REINF', name: 'Reinforcement', unit: 'kg', appliesTo: RCC_TYPES },
  { code: 'SHUT', name: 'Shuttering', unit: 'm2', appliesTo: RCC_TYPES },
  { code: 'CONC', name: 'Concreting', unit: 'm3', appliesTo: RCC_TYPES },
  { code: 'BRICK', name: 'Brickwork', unit: 'm3', appliesTo: ['wall'] },
  { code: 'PLAST', name: 'Plaster', unit: 'm2', appliesTo: ['wall'] },
  { code: 'FIX', name: 'Fixing', unit: 'nos', appliesTo: ['door', 'window'] },
];
const SUMMARY_KEY: Record<string, 'concrete' | 'shuttering' | 'steel' | 'brickwork' | 'plaster' | undefined> = {
  CONC: 'concrete',
  SHUT: 'shuttering',
  REINF: 'steel',
  BRICK: 'brickwork',
  PLAST: 'plaster',
};

const r = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const mm = (n: number) => n / 1000;
const pos = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const EPS = 1e-6;

export const gridLabel = (axis: 'X' | 'Y', i: number) => `${axis}${i + 1}`;

/** Blank layout of the given size, every grid point filled with `fill`. */
export function makeLayout(nx: number, ny: number, fill: string): string[][] {
  return Array.from({ length: ny }, () => Array.from({ length: nx }, () => fill));
}

/** Keep existing cells when the grid size changes. */
export function resizeLayout(layout: string[][], nx: number, ny: number, fill: string): string[][] {
  return Array.from({ length: ny }, (_, y) => Array.from({ length: nx }, (_, x) => layout[y]?.[x] ?? fill));
}

/**
 * Parse "3230, 2115" or "3230 2115" into numbers (mm); "3000*40" (or 3000x40) is 40 spacings of
 * 3000. Returns null if any part is not a positive number; an empty text gives [] when allowEmpty
 * (a boundary wall on one line has no Y spacing).
 */
export function parseSpans(text: string, allowEmpty = false): number[] | null {
  const nums: number[] = [];
  for (const part of text.split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+(?:\.\d+)?)[*x×](\d+)$/i.exec(part);
    if (!m) {
      nums.push(Number(part));
      continue;
    }
    const times = Number(m[2]);
    if (!(times >= 1 && times <= 400)) return null;
    for (let i = 0; i < times; i++) nums.push(Number(m[1]));
  }
  if (!nums.length) return allowEmpty ? [] : null;
  return nums.every(pos) ? nums : null;
}

/** Spacings as text, repeated values written as "3000*40". */
export function formatSpans(spans: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < spans.length; ) {
    let j = i;
    while (j < spans.length && spans[j] === spans[i]) j++;
    const n = j - i;
    out.push(n >= 3 ? `${spans[i]}*${n}` : Array(n).fill(String(spans[i])).join(', '));
    i = j;
  }
  return out.join(', ');
}

export const kindOf = (spec: Pick<BuilderSpec, 'kind'>): StructureKind => spec.kind ?? 'building';

/** Problems with the project / model names (section 1). */
export function headerErrors(spec: BuilderSpec): string[] {
  const errors: string[] = [];
  if (!spec.projectId.trim() || !ID_RE.test(spec.projectId.trim())) errors.push('Project ID is required (letters, digits, - _ . only), e.g. PMC-SEC-003.');
  if (!spec.projectName.trim()) errors.push('Project name is required.');
  if (!spec.modelId.trim() || !ID_RE.test(spec.modelId.trim())) errors.push('Model ID is required (letters, digits, - _ . only), e.g. SEC-CABIN-D85.');
  if (!spec.revision.trim()) errors.push('Revision is required, e.g. R01.');
  if (!spec.buildingName.trim()) errors.push('Building name is required.');
  return errors;
}

export function buildModel(spec: BuilderSpec): BuildResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const refs: Record<string, ElementRef> = {};
  const omit = new Set(spec.omit ?? []);
  const fail = (): BuildResult => ({ errors, warnings, document: null, summary: null, refs: {}, auto: {} });

  errors.push(...headerErrors(spec));
  if (kindOf(spec) === 'free') return buildFree(spec, errors, warnings);
  if (kindOf(spec) === 'rooms') return buildRooms(spec, errors, warnings);
  const boundary = kindOf(spec) === 'boundary';

  // ---- grid ----
  if (!spec.xSpans.every(pos)) errors.push('X spacings must be positive numbers (mm).');
  if (!spec.ySpans.every(pos)) errors.push('Y spacings must be positive numbers (mm).');
  const nx = spec.xSpans.length + 1;
  const ny = spec.ySpans.length + 1;
  if (nx * ny > 400) errors.push(`The grid has ${nx * ny} points; the builder supports up to 400.`);

  // ---- schedules ----
  const footings = new Map<string, FootingType>();
  spec.footingTypes.forEach((f, i) => {
    const code = f.code.trim();
    if (!code) return errors.push(`Footing schedule row ${i + 1}: code is required.`);
    if (footings.has(code)) errors.push(`Footing code "${code}" is used twice.`);
    if (!pos(f.w) || !pos(f.d) || !pos(f.t)) errors.push(`Footing ${code}: length, width and depth (D) must be positive (mm).`);
    footings.set(code, { ...f, code });
  });
  const columns = new Map<string, ColumnType>();
  spec.columnTypes.forEach((c, i) => {
    const code = c.code.trim();
    if (!code) return errors.push(`Column schedule row ${i + 1}: code is required.`);
    if (columns.has(code)) errors.push(`Column code "${code}" is used twice.`);
    if (!pos(c.w) || !pos(c.d)) errors.push(`Column ${code}: size must be positive (mm).`);
    if (!footings.has(c.footing.trim())) errors.push(`Column ${code}: footing "${c.footing}" is not in the footing schedule.`);
    columns.set(code, { ...c, code, footing: c.footing.trim() });
  });
  const openingTypes = new Map<string, OpeningType>();
  spec.openingTypes.forEach((o, i) => {
    const mark = o.mark.trim();
    if (!mark) return errors.push(`Door/window schedule row ${i + 1}: mark is required.`);
    if (openingTypes.has(mark)) errors.push(`Door/window mark "${mark}" is used twice.`);
    if (!pos(o.w) || !pos(o.h) || !(o.sill >= 0)) errors.push(`Opening ${mark}: width and height must be positive, sill 0 or more (mm).`);
    openingTypes.set(mark, { ...o, mark });
  });

  // ---- levels / members ----
  if (!pos(spec.foundationDepth)) errors.push('Foundation depth (footing bottom below ground) must be positive (mm).');
  if (!pos(spec.roofLevel)) errors.push('Roof level must be positive (mm above ground).');
  if (spec.plinthBeam.enabled && (!pos(spec.plinthBeam.w) || !pos(spec.plinthBeam.h))) errors.push('Plinth beam size must be positive (mm).');
  if (spec.roofBeam.enabled && (!pos(spec.roofBeam.w) || !pos(spec.roofBeam.h))) errors.push('Roof beam size must be positive (mm).');
  if (spec.slab.enabled && !pos(spec.slab.t)) errors.push('Slab thickness must be positive (mm).');
  if (spec.slab.enabled && !(spec.slab.overhang >= 0)) errors.push('Slab overhang cannot be negative.');
  if (spec.walls.enabled && !pos(spec.walls.t)) errors.push('Wall thickness must be positive (mm).');
  if (spec.lintel.enabled && (!pos(spec.lintel.h) || !(spec.lintel.bearing >= 0))) errors.push('Lintel depth must be positive and bearing 0 or more (mm).');
  if (spec.chhajja.enabled && (!pos(spec.chhajja.projection) || !pos(spec.chhajja.t))) errors.push('Sunshade projection and thickness must be positive (mm).');
  (['footing', 'column', 'beam', 'slab'] as const).forEach((k) => {
    if (!(spec.steel[k] >= 0)) errors.push(`Steel rate for ${k} must be 0 or more (kg/m³).`);
  });
  if (errors.length) return fail();

  // ---- grid coordinates (centred on 0) ----
  const cum = (spans: number[]) => spans.reduce<number[]>((a, s) => [...a, a[a.length - 1] + mm(s)], [0]);
  const xsRaw = cum(spec.xSpans);
  const zsRaw = cum(spec.ySpans);
  const xs = xsRaw.map((x) => r(x - xsRaw[xsRaw.length - 1] / 2, 4));
  // Y1 is the bottom edge of the plan (the front). The default camera looks from +Z, so Y grows
  // towards -Z: the 3D view then reads like the drawing, with X1 on the left and Y1 in front.
  const zs = zsRaw.map((z) => r(zsRaw[zsRaw.length - 1] / 2 - z, 4) + 0);

  type Pt = { xi: number; yi: number; col: ColumnType; foot: FootingType; key: string };
  const pts: Pt[] = [];
  for (let yi = 0; yi < ny; yi++) {
    for (let xi = 0; xi < nx; xi++) {
      const code = (spec.layout[yi]?.[xi] ?? '').trim();
      if (!code) continue;
      const col = columns.get(code);
      if (!col) {
        errors.push(`Grid point ${gridLabel('X', xi)}/${gridLabel('Y', yi)} uses column "${code}", which is not in the column schedule.`);
        continue;
      }
      pts.push({ xi, yi, col, foot: footings.get(col.footing)!, key: `${gridLabel('X', xi)}${gridLabel('Y', yi)}` });
    }
  }
  if (!pts.length) errors.push('Place at least one column on the grid.');
  if (errors.length) return fail();

  const prefix = spec.modelId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10) || 'MDL';
  const bId = `BLD-${prefix}`;
  const depth = mm(spec.foundationDepth);
  const roof = mm(spec.roofLevel);
  const elements: ModelDocument['elements'] = [];
  const sum: BuildSummary = {
    footings: 0,
    columns: 0,
    beams: 0,
    slabs: 0,
    walls: 0,
    doors: 0,
    windows: 0,
    lintels: 0,
    chhajjas: 0,
    concrete: 0,
    shuttering: 0,
    steel: 0,
    brickwork: 0,
    plaster: 0,
  };
  const qty = (conc: number, shut: number, rate: number) => {
    sum.concrete += conc;
    sum.shuttering += shut;
    const q: Record<string, { quantity: number; unit: 'kg' | 'm2' | 'm3' }> = {
      SHUT: { quantity: r(shut, 2), unit: 'm2' },
      CONC: { quantity: r(conc, 3), unit: 'm3' },
    };
    if (rate > 0) {
      q.REINF = { quantity: r(conc * rate, 1), unit: 'kg' };
      sum.steel += conc * rate;
    }
    return q;
  };

  // ---- footings + columns ----
  pts.forEach((p) => {
    const fw = mm(p.foot.w), fd = mm(p.foot.d), ft = mm(p.foot.t);
    if (ft >= depth) warnings.push(`Footing ${p.foot.code} at ${p.key} is deeper (${p.foot.t} mm) than the foundation depth; it would stick out of the ground.`);
    elements.push({
      id: `${prefix}-FTG-${p.key}`,
      code: `${p.foot.code}-${p.key}`,
      type: 'footing',
      buildingId: bId,
      levelId: 'FDN',
      geometry: { shape: 'box', position: [xs[p.xi], r(-depth + ft / 2, 4), zs[p.yi]], size: [fw, r(ft, 4), fd] },
      plannedQuantities: qty(fw * fd * ft, 2 * (fw + fd) * ft, spec.steel.footing),
      notes: `Footing ${p.foot.code} ${p.foot.w}×${p.foot.d}, D ${p.foot.t} mm`,
    });
    refs[`${prefix}-FTG-${p.key}`] = { kind: 'footing', xi: p.xi, yi: p.yi };
    sum.footings++;
    const cw = mm(p.col.w), cd = mm(p.col.d);
    const bottom = -depth + ft;
    const h = roof - bottom;
    elements.push({
      id: `${prefix}-COL-${p.key}`,
      code: `${p.col.code}-${p.key}`,
      type: 'column',
      buildingId: bId,
      levelId: 'GF',
      geometry: { shape: 'box', position: [xs[p.xi], r(bottom + h / 2, 4), zs[p.yi]], size: [cw, r(h, 4), cd] },
      plannedQuantities: qty(cw * cd * h, 2 * (cw + cd) * h, spec.steel.column),
      notes: `Column ${p.col.code} ${p.col.w}×${p.col.d} mm, from footing top to roof level`,
    });
    refs[`${prefix}-COL-${p.key}`] = { kind: 'column', xi: p.xi, yi: p.yi };
    sum.columns++;
  });

  // ---- spans between consecutive columns along every grid line ----
  type Span = { a: Pt; b: Pt; axis: 'x' | 'z' };
  const spans: Span[] = [];
  for (let yi = 0; yi < ny; yi++) {
    const row = pts.filter((p) => p.yi === yi).sort((a, b) => a.xi - b.xi);
    // a boundary wall only joins neighbouring piers (around a plot, never across it)
    row.slice(0, -1).forEach((a, i) => (!boundary || row[i + 1].xi - a.xi === 1) && spans.push({ a, b: row[i + 1], axis: 'x' }));
  }
  for (let xi = 0; xi < nx; xi++) {
    const line = pts.filter((p) => p.xi === xi).sort((a, b) => a.yi - b.yi);
    line.slice(0, -1).forEach((a, i) => (!boundary || line[i + 1].yi - a.yi === 1) && spans.push({ a, b: line[i + 1], axis: 'z' }));
  }
  /** Clear span between the two column faces and its mid-point along the span axis (metres). */
  const clearSpan = (s: Span) => {
    const ax = s.axis === 'x';
    const ga = ax ? xs[s.a.xi] : zs[s.a.yi];
    const gb = ax ? xs[s.b.xi] : zs[s.b.yi];
    const dir = gb >= ga ? 1 : -1; // Z decreases from Y1 to Y2
    const start = ga + (dir * (ax ? mm(s.a.col.w) : mm(s.a.col.d))) / 2;
    const end = gb - (dir * (ax ? mm(s.b.col.w) : mm(s.b.col.d))) / 2;
    return { len: (end - start) * dir, mid: (start + end) / 2, ga, dir };
  };
  const lineOf = (s: Span) => (s.axis === 'x' ? zs[s.a.yi] : xs[s.a.xi]);
  const spanKey = (s: Span) => `${s.a.key}-${s.b.key}`;
  const isOuter = (s: Span) => (s.axis === 'x' ? s.a.yi === 0 || s.a.yi === ny - 1 : s.a.xi === 0 || s.a.xi === nx - 1);

  // ---- beams ----
  const addBeams = (tag: 'PB' | 'RB', levelId: string, top: number, size: BeamSize, label: string) => {
    if (!size.enabled) return;
    const w = mm(size.w), h = mm(size.h);
    spans.forEach((s) => {
      const ax = s.axis === 'x';
      const code = `${tag}-${spanKey(s)}`;
      if (omit.has(code)) return;
      const { len, mid } = clearSpan(s);
      if (len <= 0) {
        warnings.push(`${label} ${s.a.key}–${s.b.key}: columns touch, no beam generated.`);
        return;
      }
      elements.push({
        id: `${prefix}-${code}`,
        code,
        type: 'beam',
        buildingId: bId,
        levelId,
        geometry: {
          shape: 'box',
          position: ax ? [r(mid, 4), r(top - h / 2, 4), lineOf(s)] : [lineOf(s), r(top - h / 2, 4), r(mid, 4)],
          size: ax ? [r(len, 4), r(h, 4), w] : [w, r(h, 4), r(len, 4)],
        },
        plannedQuantities: qty(w * h * len, (2 * h + w) * len, spec.steel.beam),
        notes: `${label} ${size.w}×${size.h} mm, clear span ${Math.round(len * 1000)} mm`,
      });
      refs[`${prefix}-${code}`] = { kind: 'beam', code, tag };
      sum.beams++;
    });
  };
  addBeams('PB', 'GF', 0, spec.plinthBeam, 'Plinth beam');
  addBeams('RB', 'RF', roof, spec.roofBeam, boundary ? 'Top (coping) beam' : 'Roof beam');
  if (!spans.length && (spec.plinthBeam.enabled || spec.roofBeam.enabled)) warnings.push('Only one column on a grid line: no beams were generated.');

  // ---- walls with door / window openings, lintels and chhajjas ----
  if (spec.walls.enabled) {
    const t = mm(spec.walls.t);
    // Walls stand on the plinth (top at ground level 0) and go up to the roof beam soffit.
    const H = spec.roofBeam.enabled ? roof - mm(spec.roofBeam.h) : roof;
    if (!(H > 0)) errors.push('Roof level is not above the roof beam depth: walls would have no height.');

    const byWall = new Map<string, { p: OpeningPlacement; ot: OpeningType; row: number }[]>();
    spec.openings.forEach((p, row) => {
      const ot = openingTypes.get(p.mark.trim());
      if (!ot) return errors.push(`Opening row ${row + 1}: mark "${p.mark}" is not in the door/window schedule.`);
      byWall.set(p.wall, [...(byWall.get(p.wall) ?? []), { p, ot, row }]);
    });

    const wallSpans = spans.filter((s) => ((spec.walls.internal && !boundary) || isOuter(s)) && !omit.has(`W-${spanKey(s)}`));
    const wallKeys = new Set(wallSpans.map(spanKey));
    spec.openings.forEach((p, row) => {
      if (!wallKeys.has(p.wall)) errors.push(`Opening row ${row + 1}: wall "${p.wall}" does not exist for this grid / column layout.`);
    });

    if (H > 0) {
      wallSpans.forEach((s) => {
        const ax = s.axis === 'x';
        const key = spanKey(s);
        const { len: L, mid, ga, dir } = clearSpan(s);
        if (L <= 0) return;
        const line = lineOf(s);
        const outSign = line > EPS ? 1 : line < -EPS ? -1 : 0; // which side is outside (away from the centre)
        const at = (along: number, y: number): [number, number, number] => (ax ? [r(mid + along, 4), r(y, 4), line] : [line, r(y, 4), r(mid + along, 4)]);

        const openings: WallOpening[] = [];
        const placed: { mark: string; row: number; from: number; to: number }[] = []; // mm from the wall's first grid point, for messages
        let lintelVol = 0;
        (byWall.get(key) ?? []).forEach(({ p, ot, row }, n) => {
          const w = mm(ot.w), h = mm(ot.h);
          const sill = ot.kind === 'door' ? 0 : mm(ot.sill); // doors always start at the floor, whatever was typed
          const c = p.offset === null || !Number.isFinite(p.offset) ? 0 : ga + dir * mm(p.offset) - mid; // from wall centre, world axis
          const label = `Opening row ${row + 1} (${ot.mark} on wall ${key})`;
          const posMm = Math.round((mid + c - ga) * dir * 1000); // centre, mm from the first grid point
          const from = posMm - ot.w / 2;
          const to = posMm + ot.w / 2;
          if (c - w / 2 < -L / 2 - EPS || c + w / 2 > L / 2 + EPS) {
            const lo = Math.round((mid - L / 2 - ga) * dir * 1000);
            const hi = Math.round((mid + L / 2 - ga) * dir * 1000);
            const [a, b] = lo < hi ? [lo, hi] : [hi, lo];
            return errors.push(
              ot.w > Math.round(L * 1000)
                ? `${label}: ${ot.w} mm is wider than the ${Math.round(L * 1000)} mm wall between the columns. Use a smaller size or another wall.`
                : `${label}: at position ${posMm} it runs from ${from} to ${to} mm, outside the wall (${a}–${b} mm between the column faces). Use a position from ${a + ot.w / 2} to ${b - ot.w / 2}.`,
            );
          }
          if (sill + h > H + EPS) return errors.push(`${label}: sill ${ot.sill} + height ${ot.h} mm is taller than the ${Math.round(H * 1000)} mm wall.`);
          const hit = openings.findIndex((o) => Math.abs(o.center - c) < (o.width + w) / 2 - EPS && sill < o.bottom + o.height - EPS && o.bottom < sill + h - EPS);
          if (hit >= 0) {
            const o = placed[hit];
            const [lo, hi] = [Math.max(Math.min(from, to), Math.min(o.from, o.to)), Math.min(Math.max(from, to), Math.max(o.from, o.to))];
            return errors.push(
              `${label}: ${ot.mark} (${Math.min(from, to)}–${Math.max(from, to)} mm) overlaps ${o.mark} from row ${o.row + 1} (${Math.min(o.from, o.to)}–${Math.max(o.from, o.to)} mm) between ${lo} and ${hi} mm. Move one of them with ◀ ▶, or put it on another wall.`,
            );
          }
          openings.push({ center: r(c, 4), bottom: r(sill, 4), width: w, height: h });
          placed.push({ mark: ot.mark, row, from, to });

          // door / window shutter panel inside the opening
          const isDoor = ot.kind === 'door';
          const panelT = Math.min(0.04, t / 2);
          elements.push({
            id: `${prefix}-OPN-${key}-${n + 1}`,
            code: `${ot.mark}-${key}`,
            type: isDoor ? 'door' : 'window',
            buildingId: bId,
            levelId: 'GF',
            geometry: { shape: 'box', position: at(c, sill + h / 2), size: ax ? [w, h, panelT] : [panelT, h, w] },
            plannedQuantities: { FIX: { quantity: 1, unit: 'nos' } },
            notes: `${ot.kind[0].toUpperCase()}${ot.kind.slice(1)} ${ot.mark} ${ot.w}×${ot.h} mm, sill ${ot.sill} mm`,
          });
          refs[`${prefix}-OPN-${key}-${n + 1}`] = { kind: 'opening', row };
          if (isDoor) sum.doors++;
          else sum.windows++;

          // RCC lintel over the opening
          const top = sill + h;
          let lintelTop = top;
          const bearing = mm(spec.lintel.bearing);
          const lintelCode = `L-${ot.mark}-${key}`;
          if (spec.lintel.enabled && !omit.has(lintelCode)) {
            const lh = mm(spec.lintel.h);
            if (top + lh > H + EPS) {
              warnings.push(`${ot.mark} on wall ${key}: no room for a ${spec.lintel.h} mm lintel under the roof beam — the roof beam acts as lintel.`);
            } else {
              const lo = Math.max(c - w / 2 - bearing, -L / 2);
              const hi = Math.min(c + w / 2 + bearing, L / 2);
              const ll = hi - lo;
              // Drawn 10 mm thicker than the wall so it shows on both wall faces; quantities use the wall thickness.
              const lt = r(t + 0.01, 4);
              elements.push({
                id: `${prefix}-LNT-${key}-${n + 1}`,
                code: lintelCode,
                type: 'lintel',
                buildingId: bId,
                levelId: 'GF',
                geometry: { shape: 'box', position: at((lo + hi) / 2, top + lh / 2), size: ax ? [r(ll, 4), r(lh, 4), lt] : [lt, r(lh, 4), r(ll, 4)] },
                plannedQuantities: qty(ll * t * lh, 2 * lh * ll + t * w, spec.steel.beam),
                notes: `RCC lintel ${Math.round(ll * 1000)} × ${spec.walls.t} × ${spec.lintel.h} mm over ${ot.mark}`,
              });
              refs[`${prefix}-LNT-${key}-${n + 1}`] = { kind: 'lintel', code: lintelCode, row };
              lintelVol += ll * t * lh;
              lintelTop = top + lh;
              sum.lintels++;
            }
          }

          // chhajja outside, over windows (and doors if chosen), on outer walls only
          const chhajjaCode = `CH-${ot.mark}-${key}`;
          if (spec.chhajja.enabled && !boundary && isOuter(s) && outSign !== 0 && (!isDoor || spec.chhajja.overDoors) && !omit.has(chhajjaCode)) {
            const pr = mm(spec.chhajja.projection), ct = mm(spec.chhajja.t);
            const cl = Math.min(w + 2 * bearing, L);
            const cc = Math.max(Math.min(c, L / 2 - cl / 2), -L / 2 + cl / 2);
            const cp = at(cc, lintelTop - ct / 2);
            const off = r(line + outSign * (t / 2 + pr / 2), 4);
            if (ax) cp[2] = off;
            else cp[0] = off;
            elements.push({
              id: `${prefix}-CHJ-${key}-${n + 1}`,
              code: chhajjaCode,
              type: 'chhajja',
              buildingId: bId,
              levelId: 'GF',
              geometry: { shape: 'box', position: cp, size: ax ? [r(cl, 4), r(ct, 4), r(pr, 4)] : [r(pr, 4), r(ct, 4), r(cl, 4)] },
              plannedQuantities: qty(cl * pr * ct, cl * pr + (cl + 2 * pr) * ct, spec.steel.slab),
              notes: `Sunshade ${spec.chhajja.projection} mm projection, ${spec.chhajja.t} mm thick over ${ot.mark}`,
            });
            refs[`${prefix}-CHJ-${key}-${n + 1}`] = { kind: 'chhajja', code: chhajjaCode, row };
            sum.chhajjas++;
          }
        });

        const openArea = openings.reduce((a, o) => a + o.width * o.height, 0);
        const brick = (L * H - openArea) * t - lintelVol;
        const plaster = 2 * (L * H - openArea);
        sum.brickwork += brick;
        sum.plaster += plaster;
        elements.push({
          id: `${prefix}-WAL-${key}`,
          code: `W-${key}`,
          type: 'wall',
          buildingId: bId,
          levelId: 'GF',
          geometry: {
            shape: 'wall',
            position: at(0, H / 2),
            size: ax ? [r(L, 4), r(H, 4), t] : [t, r(H, 4), r(L, 4)],
            ...(openings.length ? { openings } : {}),
          },
          plannedQuantities: { BRICK: { quantity: r(brick, 3), unit: 'm3' }, PLAST: { quantity: r(plaster, 2), unit: 'm2' } },
          notes: `${spec.walls.t} mm wall, ${Math.round(L * 1000)} × ${Math.round(H * 1000)} mm, ${openings.length} opening(s)`,
        });
        refs[`${prefix}-WAL-${key}`] = { kind: 'wall', code: `W-${key}`, wall: key };
        sum.walls++;
      });
    }
  }
  if (errors.length) return fail();

  // ---- slab over the outline of all columns ----
  if (spec.slab.enabled && !boundary) {
    const t = mm(spec.slab.t), ov = mm(spec.slab.overhang);
    const minX = Math.min(...pts.map((p) => xs[p.xi] - mm(p.col.w) / 2)) - ov;
    const maxX = Math.max(...pts.map((p) => xs[p.xi] + mm(p.col.w) / 2)) + ov;
    const minZ = Math.min(...pts.map((p) => zs[p.yi] - mm(p.col.d) / 2)) - ov;
    const maxZ = Math.max(...pts.map((p) => zs[p.yi] + mm(p.col.d) / 2)) + ov;
    const sx = maxX - minX, sz = maxZ - minZ;
    if (pts.length < 3) warnings.push('A roof slab with fewer than 3 columns is unusual — check the layout.');
    if (pts.length < nx * ny) warnings.push('Some grid points have no column; the slab is still drawn over the full outline — check it against the drawing.');
    elements.push({
      id: `${prefix}-SLAB-RF`,
      code: 'SL-RF',
      type: 'slab',
      buildingId: bId,
      levelId: 'RF',
      geometry: { shape: 'box', position: [r((minX + maxX) / 2, 4), r(roof + t / 2, 4), r((minZ + maxZ) / 2, 4)], size: [r(sx, 4), r(t, 4), r(sz, 4)] },
      plannedQuantities: qty(sx * sz * t, sx * sz + 2 * (sx + sz) * t, spec.steel.slab),
      notes: `Roof slab ${spec.slab.t} mm, overhang ${spec.slab.overhang} mm`,
    });
    refs[`${prefix}-SLAB-RF`] = { kind: 'slab' };
    sum.slabs++;
  }

  // ---- elements added by hand on top of the template ----
  const extras = spec.extraElements ?? [];
  if (extras.length) {
    const taken = new Set(elements.map((e) => e.code));
    errors.push(...freeErrors(extras, 'Added element', taken));
    if (errors.length) return fail();
    const added = extras.map((f, i) => {
      const id = `${prefix}-X-${f.code.trim().replace(/[^A-Za-z0-9_.-]+/g, '_')}`;
      refs[id] = { kind: 'extra', index: i };
      return boxElement(f, id, bId, 0, 0, spec.steel, sum);
    });
    cutOpenings(extras, added, sum);
    elements.push(...added);
    warnings.push(`${extras.length} element${extras.length === 1 ? ' was' : 's were'} added by hand — check their position and size against the drawing.`);
  }

  return finishModel(spec, { elements, sum, errors, warnings, refs, bId, foundation: -depth, roof, removed: omit.size });
}

interface Built {
  elements: ModelDocument['elements'];
  sum: BuildSummary;
  errors: string[];
  warnings: string[];
  refs: Record<string, ElementRef>;
  bId: string;
  /** Lowest and highest level (m): footing bottom (negative) and roof. */
  foundation: number;
  roof: number;
  /** Elements removed by hand (spec.omit). */
  removed: number;
  /** Levels between ground and roof (upper floors), elevation in m. */
  floorLevels?: { id: string; name: string; elevation: number }[];
}

/** Steel notes, typed-in quantities, totals and the model document — the same for every kind. */
function finishModel(spec: BuilderSpec, b: Built): BuildResult {
  const { elements, sum, errors, warnings, refs, bId } = b;
  const fail = (): BuildResult => ({ errors, warnings, document: null, summary: null, refs: {}, auto: {} });
  if (Object.values(spec.steel).some((v) => v > 0)) warnings.push('Reinforcement (kg) is estimated from kg/m³ rates — replace with the bar bending schedule (BBS) quantities when available.');
  if (Object.values(spec.steel).some((v) => v === 0)) warnings.push('Element types with steel rate 0 have no reinforcement quantity (shown as "Not configured").');

  const document: ModelDocument = {
    format: 'pmc-procedural-model',
    formatVersion: 1,
    project: { id: spec.projectId.trim(), name: spec.projectName.trim(), ...(spec.location?.trim() ? { location: spec.location.trim() } : {}) },
    model: {
      id: spec.modelId.trim(),
      name: spec.modelName.trim() || `${spec.buildingName.trim()} — Structure`,
      revision: spec.revision.trim(),
      lengthUnit: 'm',
      upAxis: 'y',
      source: {
        type: 'model-builder',
        builderSpec: spec,
        drawings: spec.drawingRefs,
        kind: kindOf(spec),
        grid: { xSpansMm: spec.xSpans, ySpansMm: spec.ySpans },
        columnSchedule: spec.columnTypes,
        footingSchedule: spec.footingTypes,
        openingSchedule: spec.openingTypes,
        steelRatesKgPerM3: spec.steel,
        materialNorms: withNormDefaults(spec.materialNorms),
        note: 'Built in the Model Builder from values read off the drawing(s). Verify against the approved drawing.',
      },
    },
    buildings: [{ id: bId, name: spec.buildingName.trim() }],
    levels: [
      { id: 'FDN', name: 'Foundation', buildingId: bId, elevation: r(b.foundation, 3) },
      { id: 'GF', name: 'Ground / Plinth', buildingId: bId, elevation: 0 },
      ...(b.floorLevels ?? []).map((l) => ({ ...l, buildingId: bId, elevation: r(l.elevation, 3) })),
      { id: 'RF', name: kindOf(spec) === 'boundary' ? 'Top of wall' : 'Roof', buildingId: bId, elevation: r(b.roof, 3) },
    ],
    activities: ACTIVITIES.map((a) => ({ ...a, appliesTo: [...a.appliesTo] })),
    elements,
  } as ModelDocument;

  // ---- planned quantities typed in by hand replace the calculated ones ----
  const auto: Record<string, Record<string, number>> = {};
  let typed = 0;
  for (const e of elements) {
    auto[e.id] = Object.fromEntries(Object.entries(e.plannedQuantities).map(([k, q]) => [k, q.quantity]));
    const over = spec.qtyOverride?.[e.code];
    if (!over) continue;
    for (const [act, value] of Object.entries(over)) {
      const def = ACTIVITIES.find((a) => a.code === act);
      if (!def || !def.appliesTo.includes(e.type)) continue; // stale entry after a change of the model
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        errors.push(`${e.code}: planned ${def.name} must be a number of 0 or more (${def.unit}), or set back to Auto.`);
        continue;
      }
      const before = e.plannedQuantities[act]?.quantity ?? 0;
      e.plannedQuantities[act] = { quantity: value, unit: def.unit };
      const key = SUMMARY_KEY[act];
      if (key) sum[key] += value - before;
      typed++;
    }
  }
  const norms = withNormDefaults(spec.materialNorms);
  errors.push(...normErrors(norms));
  if (errors.length) return fail();
  sum.materials = elements.reduce((acc, e) => addMaterials(acc, materialsFor(Object.fromEntries(Object.entries(e.plannedQuantities).map(([k, q]) => [k, q.quantity])), norms)), emptyMaterials());
  if (typed) warnings.push(`${typed} planned quantit${typed === 1 ? 'y was' : 'ies were'} entered by hand instead of calculated — check against the drawing / BOQ.`);

  sum.concrete = r(sum.concrete, 3);
  sum.shuttering = r(sum.shuttering, 2);
  sum.steel = r(sum.steel, 1);
  sum.brickwork = r(sum.brickwork, 3);
  sum.plaster = r(sum.plaster, 2);
  if (b.removed) warnings.push(`${b.removed} element${b.removed === 1 ? ' was' : 's were'} removed by hand in the 3D preview (beams / walls / lintels / chhajjas) — check against the drawing.`);
  return { errors, warnings, document, summary: sum, refs, auto };
}

const emptySummary = (): BuildSummary => ({
  footings: 0,
  columns: 0,
  beams: 0,
  slabs: 0,
  walls: 0,
  doors: 0,
  windows: 0,
  lintels: 0,
  chhajjas: 0,
  concrete: 0,
  shuttering: 0,
  steel: 0,
  brickwork: 0,
  plaster: 0,
});

const STEEL_OF: Partial<Record<ElementType, keyof SteelRates>> = {
  footing: 'footing',
  column: 'column',
  beam: 'beam',
  lintel: 'beam',
  slab: 'slab',
  chhajja: 'slab',
};
const COUNT_OF: Record<ElementType, keyof BuildSummary> = {
  footing: 'footings',
  column: 'columns',
  beam: 'beams',
  slab: 'slabs',
  wall: 'walls',
  door: 'doors',
  window: 'windows',
  lintel: 'lintels',
  chhajja: 'chhajjas',
};

/** Problems of a list of box elements (free model or extras), in plain words. */
function freeErrors(list: FreeElement[], what: string, taken: Set<string> = new Set()): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  list.forEach((f, i) => {
    const code = (f.code ?? '').trim();
    const label = `${what} row ${i + 1}${code ? ` (${code})` : ''}`;
    if (!code) errors.push(`${label}: code is required, e.g. F1, C1, W-FRONT.`);
    else if (seen.has(code) || taken.has(code)) errors.push(`Element code "${code}" is used twice — every element needs its own code.`);
    seen.add(code);
    if (!ELEMENT_TYPES.includes(f.type)) errors.push(`${label}: choose its type.`);
    if (![f.x, f.y, f.z].every((n) => typeof n === 'number' && Number.isFinite(n))) errors.push(`${label}: position X, Y and bottom level must be numbers (mm).`);
    if (!pos(f.l) || !pos(f.w) || !pos(f.h)) errors.push(`${label}: length, width and height must be positive (mm).`);
  });
  return errors;
}

/** One element from a box (mm), centred on (cx, cy), with quantities from the box itself. */
function boxElement(f: FreeElement, id: string, bId: string, cx: number, cy: number, steel: SteelRates, sum: BuildSummary): ModelDocument['elements'][number] {
  const L = mm(f.l), W = mm(f.w), H = mm(f.h);
  const position: [number, number, number] = [r(mm(f.x - cx), 4), r(mm(f.z) + H / 2, 4), r(-mm(f.y - cy), 4) + 0];
  const size: [number, number, number] = [r(L, 4), r(H, 4), r(W, 4)];
  const q: Record<string, { quantity: number; unit: 'kg' | 'm2' | 'm3' | 'nos' }> = {};
  const rate = STEEL_OF[f.type];
  if (rate) {
    const conc = L * W * H;
    const long = Math.max(L, W), short = Math.min(L, W);
    const shut =
      f.type === 'footing' || f.type === 'column' ? 2 * (L + W) * H : f.type === 'beam' || f.type === 'lintel' ? (2 * H + short) * long : L * W + 2 * (L + W) * H;
    q.SHUT = { quantity: r(shut, 2), unit: 'm2' };
    q.CONC = { quantity: r(conc, 3), unit: 'm3' };
    sum.concrete += conc;
    sum.shuttering += shut;
    if (steel[rate] > 0) {
      q.REINF = { quantity: r(conc * steel[rate], 1), unit: 'kg' };
      sum.steel += conc * steel[rate];
    }
  } else if (f.type === 'wall') {
    const brick = L * W * H, plaster = 2 * Math.max(L, W) * H;
    q.BRICK = { quantity: r(brick, 3), unit: 'm3' };
    q.PLAST = { quantity: r(plaster, 2), unit: 'm2' };
    sum.brickwork += brick;
    sum.plaster += plaster;
  } else {
    q.FIX = { quantity: 1, unit: 'nos' };
  }
  sum[COUNT_OF[f.type]]++;
  return {
    id,
    code: f.code.trim(),
    type: f.type,
    buildingId: bId,
    levelId: f.type === 'footing' ? 'FDN' : f.type === 'slab' ? 'RF' : 'GF',
    geometry: { shape: f.type === 'wall' ? 'wall' : 'box', position, size },
    plannedQuantities: q,
    notes: `${f.type[0].toUpperCase()}${f.type.slice(1)} ${f.l} × ${f.w} × ${f.h} mm, bottom at ${f.z} mm`,
  };
}

const STAIR_WAIST = 150;

/** A stair flight (plan box in mm, climbing towards `up` on the plan): waist slab + steps, as an RCC slab element. */
function stairElement(
  f: FreeElement & { level: string; steps: number; up: '+x' | '-x' | '+y' | '-y' },
  id: string,
  bId: string,
  cx: number,
  cy: number,
  steel: SteelRates,
  sum: BuildSummary,
): ModelDocument['elements'][number] {
  const L = mm(f.l), W = mm(f.w), H = mm(f.h);
  const alongX = f.up === '+x' || f.up === '-x';
  const run = alongX ? L : W;
  const width = alongX ? W : L;
  const slope = Math.hypot(run, H);
  const waist = mm(STAIR_WAIST);
  const conc = slope * width * waist + ((run * H) / (2 * f.steps)) * width;
  const shut = (slope + H) * width;
  const q: Record<string, { quantity: number; unit: 'kg' | 'm2' | 'm3' | 'nos' }> = {
    SHUT: { quantity: r(shut, 2), unit: 'm2' },
    CONC: { quantity: r(conc, 3), unit: 'm3' },
  };
  sum.concrete += conc;
  sum.shuttering += shut;
  if (steel.slab > 0) {
    q.REINF = { quantity: r(conc * steel.slab, 1), unit: 'kg' };
    sum.steel += conc * steel.slab;
  }
  sum.slabs++;
  // plan Y runs along −Z in 3D
  const up = f.up === '+y' ? '-z' : f.up === '-y' ? '+z' : f.up;
  return {
    id,
    code: f.code,
    type: 'slab',
    buildingId: bId,
    levelId: f.level,
    geometry: { shape: 'stair', position: [r(mm(f.x - cx), 4), r(mm(f.z) + H / 2, 4), r(-mm(f.y - cy), 4) + 0], size: [r(L, 4), r(H, 4), r(W, 4)], steps: f.steps, up, waist },
    plannedQuantities: q,
    notes: `Stair flight, ${f.steps} risers of ${Math.round(f.h / f.steps)} mm, going ${Math.round((alongX ? f.l : f.w) / f.steps)} mm, ${Math.round(alongX ? f.w : f.l)} mm wide, waist ${STAIR_WAIST} mm`,
  };
}

/**
 * Doors and windows that sit inside a wall box (both from a box list) cut their opening in that
 * wall: the hole is drawn and its area comes off the wall's brickwork and plaster.
 * `elements` are the built elements of `boxes`, in the same order.
 */
function cutOpenings(boxes: FreeElement[], elements: ModelDocument['elements'], sum: BuildSummary) {
  boxes.forEach((wb, i) => {
    if (wb.type !== 'wall') return;
    const alongX = wb.l >= wb.w;
    const len = alongX ? wb.l : wb.w;
    const thick = alongX ? wb.w : wb.l;
    const holes: WallOpening[] = [];
    let area = 0;
    boxes.forEach((ob) => {
      if (ob.type !== 'door' && ob.type !== 'window') return;
      const along = alongX ? ob.x - wb.x : ob.y - wb.y;
      const across = alongX ? ob.y - wb.y : ob.x - wb.x;
      const width = alongX ? ob.l : ob.w;
      const inside =
        Math.abs(across) <= thick / 2 + 50 && Math.abs(along) + width / 2 <= len / 2 + 1 && ob.z >= wb.z - 1 && ob.z + ob.h <= wb.z + wb.h + 1;
      if (!inside) return;
      // world offset along the wall: X as is; plan Y runs along −Z in 3D
      holes.push({ center: r(mm(alongX ? along : -along), 4), bottom: r(mm(ob.z - wb.z), 4), width: r(mm(width), 4), height: r(mm(ob.h), 4) });
      area += mm(width) * mm(ob.h);
    });
    // lintels over those openings sit in the wall too: their concrete is not brickwork
    let lintelVol = 0;
    boxes.forEach((lb) => {
      if (lb.type !== 'lintel') return;
      const along = alongX ? lb.x - wb.x : lb.y - wb.y;
      const across = alongX ? lb.y - wb.y : lb.x - wb.x;
      const length = alongX ? lb.l : lb.w;
      if (Math.abs(across) <= thick / 2 + 50 && Math.abs(along) + length / 2 <= len / 2 + 1 && lb.z >= wb.z - 1 && lb.z + lb.h <= wb.z + wb.h + 1)
        lintelVol += mm(length) * mm(thick) * mm(lb.h);
    });
    if (!holes.length && !lintelVol) return;
    const e = elements[i];
    if (e.geometry.shape === 'wall' && holes.length) e.geometry = { ...e.geometry, openings: holes };
    const t = mm(thick);
    const brick = Math.max((e.plannedQuantities.BRICK?.quantity ?? 0) - area * t - lintelVol, 0);
    const plaster = Math.max((e.plannedQuantities.PLAST?.quantity ?? 0) - 2 * area, 0);
    sum.brickwork -= (e.plannedQuantities.BRICK?.quantity ?? 0) - brick;
    sum.plaster -= (e.plannedQuantities.PLAST?.quantity ?? 0) - plaster;
    e.plannedQuantities = { ...e.plannedQuantities, BRICK: { quantity: r(brick, 3), unit: 'm3' }, PLAST: { quantity: r(plaster, 2), unit: 'm2' } };
    e.notes = `${e.notes}, ${holes.length} opening(s)`;
  });
}

/** A starting size (mm) for an element added by hand, by type: what a small RCC building usually has. */
export const NEW_ELEMENT: Record<ElementType, Omit<FreeElement, 'code' | 'type' | 'x' | 'y'>> = {
  footing: { z: -1000, l: 1200, w: 1200, h: 300 },
  column: { z: -700, l: 300, w: 300, h: 3700 },
  beam: { z: 2700, l: 3000, w: 230, h: 300 },
  slab: { z: 3000, l: 3000, w: 3000, h: 125 },
  wall: { z: 0, l: 3000, w: 230, h: 2700 },
  lintel: { z: 2100, l: 1500, w: 230, h: 150 },
  chhajja: { z: 2250, l: 1500, w: 450, h: 75 },
  door: { z: 0, l: 900, w: 40, h: 2100 },
  window: { z: 900, l: 1200, w: 40, h: 1200 },
};

const LINEAR: ElementType[] = ['wall', 'beam', 'lintel'];

/**
 * Where an element added by hand goes (mm, same frame as `on`): on top of the selected element,
 * centred on it. A wall / beam / lintel on another wall, beam or lintel takes its length and
 * direction; a slab takes the footprint of what it sits on; a door or window on a wall goes
 * inside the wall (door at its bottom, window at the usual sill). Nothing selected: at the centre.
 */
export function placeOn(type: ElementType, on: FreeElement | null): Omit<FreeElement, 'code'> {
  const base = NEW_ELEMENT[type];
  if (!on) return { type, x: 0, y: 0, ...base };
  const alongX = on.l >= on.w;
  const top = on.z + on.h;
  const centre = { type, x: on.x, y: on.y };
  if ((type === 'door' || type === 'window') && on.type === 'wall') {
    const thin = Math.min(on.l, on.w) + 20;
    const width = Math.min(base.l, Math.max(on.l, on.w));
    return { ...centre, z: on.z + (type === 'door' ? 0 : base.z), l: alongX ? width : thin, w: alongX ? thin : width, h: Math.min(base.h, on.h) };
  }
  if (LINEAR.includes(type) && LINEAR.includes(on.type)) return { ...centre, z: top, l: on.l, w: on.w, h: base.h };
  if (type === 'slab' && on.l >= 1000 && on.w >= 1000) return { ...centre, z: top, l: on.l, w: on.w, h: base.h };
  // keep a long element in the direction of what it stands on
  const turn = LINEAR.includes(type) && !alongX;
  return { ...centre, z: top, l: turn ? base.w : base.l, w: turn ? base.l : base.w, h: base.h };
}

/** A free model: every element as listed, quantities from its own box. */
function buildFree(spec: BuilderSpec, errors: string[], warnings: string[]): BuildResult {
  const fail = (): BuildResult => ({ errors, warnings, document: null, summary: null, refs: {}, auto: {} });
  const list = spec.freeElements ?? [];
  if (!list.length) errors.push('Add at least one element to the free model (section 2), or choose another structure type.');
  errors.push(...freeErrors(list, 'Element'));
  (['footing', 'column', 'beam', 'slab'] as const).forEach((k) => {
    if (!(spec.steel[k] >= 0)) errors.push(`Steel rate for ${k} must be 0 or more (kg/m³).`);
  });
  if (errors.length) return fail();

  const prefix = spec.modelId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10) || 'MDL';
  const bId = `BLD-${prefix}`;
  // centre the plan on 0, like the grid templates
  const cx = (Math.min(...list.map((f) => f.x - f.l / 2)) + Math.max(...list.map((f) => f.x + f.l / 2))) / 2;
  const cy = (Math.min(...list.map((f) => f.y - f.w / 2)) + Math.max(...list.map((f) => f.y + f.w / 2))) / 2;
  const sum = emptySummary();
  const refs: Record<string, ElementRef> = {};
  const ids = new Set<string>();
  const elements: ModelDocument['elements'] = list.map((f, i) => {
    const code = f.code.trim();
    let id = `${prefix}-E-${code.replace(/[^A-Za-z0-9_.-]+/g, '_')}`;
    if (ids.has(id)) id = `${id}-${i + 1}`;
    ids.add(id);
    refs[id] = { kind: 'free', index: i };
    return boxElement(f, id, bId, cx, cy, spec.steel, sum);
  });
  cutOpenings(list, elements, sum);
  warnings.push('Free model: every element is as listed — check positions and sizes against the drawing.');
  const bottoms = list.map((f) => mm(f.z));
  const tops = list.map((f) => mm(f.z + f.h));
  return finishModel(spec, {
    elements,
    sum,
    errors,
    warnings,
    refs,
    bId,
    foundation: Math.min(-0.001, ...bottoms),
    roof: Math.max(0.001, ...tops),
    removed: 0,
  });
}

/**
 * A building from its rooms. Walls run exactly on the room edges (a wall two rooms share is built
 * once); columns stand at every corner and junction of the walls, and along walls longer than
 * maxColumnSpan; footings under the columns; plinth and roof beams and the walls between column
 * faces; doors / windows in the wall they sit on, with lintels; the roof slab over the outline.
 * Sizes come from the first column / footing type and sections 4 and 5 of the form.
 */
function buildRooms(spec: BuilderSpec, errors: string[], warnings: string[]): BuildResult {
  const fail = (): BuildResult => ({ errors, warnings, document: null, summary: null, refs: {}, auto: {} });
  const rooms = spec.rooms ?? [];
  if (!rooms.length) errors.push('Add at least one room (section 2) — read the drawing with AI, or type the rooms in.');
  rooms.forEach((rm, i) => {
    const label = `Room ${i + 1}${rm.name?.trim() ? ` (${rm.name.trim()})` : ''}`;
    if (![rm.x, rm.y].every((n) => typeof n === 'number' && Number.isFinite(n))) errors.push(`${label}: X and Y must be numbers (mm).`);
    if (!pos(rm.w) || !pos(rm.d)) errors.push(`${label}: width and depth must be positive (mm).`);
  });
  const col = spec.columnTypes[0];
  const foot = col ? (spec.footingTypes.find((x) => x.code.trim() === col.footing.trim()) ?? spec.footingTypes[0]) : spec.footingTypes[0];
  if (!col || !pos(col.w) || !pos(col.d)) errors.push('Column size (section 3, first row) must be positive (mm).');
  if (!foot || !pos(foot.w) || !pos(foot.d) || !pos(foot.t)) errors.push('Footing size (section 3) must be positive (mm).');
  if (!pos(spec.foundationDepth)) errors.push('Foundation depth (footing bottom below ground) must be positive (mm).');
  if (!pos(spec.roofLevel)) errors.push('Roof level must be positive (mm above ground).');
  if (spec.plinthBeam.enabled && (!pos(spec.plinthBeam.w) || !pos(spec.plinthBeam.h))) errors.push('Plinth beam size must be positive (mm).');
  if (spec.roofBeam.enabled && (!pos(spec.roofBeam.w) || !pos(spec.roofBeam.h))) errors.push('Roof beam size must be positive (mm).');
  if (spec.slab.enabled && !pos(spec.slab.t)) errors.push('Slab thickness must be positive (mm).');
  if (!pos(spec.walls.t)) errors.push('Wall thickness must be positive (mm).');
  const maxSpan = spec.maxColumnSpan ?? 4500;
  if (!(maxSpan >= 1000)) errors.push('Longest wall between columns must be at least 1000 mm.');
  (['footing', 'column', 'beam', 'slab'] as const).forEach((k) => {
    if (!(spec.steel[k] >= 0)) errors.push(`Steel rate for ${k} must be 0 or more (kg/m³).`);
  });
  if (errors.length) return fail();

  const upper = spec.upperFloors ?? [];
  const slabT = spec.slab.enabled ? spec.slab.t : 0;
  type Floor = { tag: string; name: string; level: string; rooms: Room[]; openings: RoomOpening[]; base: number; top: number; mumty?: boolean };
  const floors: Floor[] = [{ tag: '', name: 'Ground floor', level: 'GF', rooms, openings: spec.roomOpenings ?? [], base: 0, top: spec.roofLevel }];
  upper.forEach((fl, k) => {
    const name = fl.name?.trim() || `Floor ${k + 1}`;
    if (!(fl.rooms ?? []).length) errors.push(`${name}: add at least one room (section 2).`);
    (fl.rooms ?? []).forEach((rm, i) => {
      const label = `${name}, room ${i + 1}${rm.name?.trim() ? ` (${rm.name.trim()})` : ''}`;
      if (![rm.x, rm.y].every((n) => typeof n === 'number' && Number.isFinite(n))) errors.push(`${label}: X and Y must be numbers (mm).`);
      if (!pos(rm.w) || !pos(rm.d)) errors.push(`${label}: width and depth must be positive (mm).`);
    });
    if (!(fl.height >= slabT + 2000)) errors.push(`${name}: floor-to-floor height must be at least ${slabT + 2000} mm.`);
    const below = floors[floors.length - 1];
    floors.push({ tag: `${k + 1}F-`, name, level: `${k + 1}F`, rooms: fl.rooms ?? [], openings: fl.roomOpenings ?? [], base: below.top + slabT, top: below.top + fl.height });
  });
  const pp = spec.parapet;
  if (pp?.enabled && (!pos(pp.h) || !pos(pp.t))) errors.push('Parapet height and thickness must be positive (mm).');
  const isStair = (rm: Room) => roomKind(rm) === 'room' && /stair/i.test(rm.name ?? '');
  // mumty (stair cabin) on the roof over the top floor's stair
  const last = floors[floors.length - 1];
  const mumtyH = spec.mumty?.h ?? 2440;
  const topStairs = last.rooms.filter(isStair);
  if (topStairs.length && (spec.mumty?.enabled ?? true)) {
    if (!(mumtyH >= 2000)) errors.push('Mumty height must be at least 2000 mm.');
    else floors.push({ tag: 'MT-', name: 'Mumty', level: 'RF', rooms: topStairs.map((rm) => ({ ...rm, name: 'Mumty' })), openings: [], base: last.top + slabT, top: last.top + slabT + mumtyH, mumty: true });
  }
  if (errors.length) return fail();

  // ---- wall lines from the room edges (10 mm tolerance), merged so a shared wall is built once ----
  const R = (n: number) => Math.round(n / 10) * 10;
  type Iv = [number, number];
  type Line = { axis: 'x' | 'y'; at: number; a: number; b: number };
  type Piece = { axis: 'x' | 'y'; at: number; a: number; b: number; wall: boolean };
  type Rect = { x0: number; x1: number; y0: number; y1: number };
  // A drawing read by AI often puts one wall a little apart in two rooms (3000 in one, 3150 in the next): room edges
  // closer than SNAP become one line, so no second wall stands right in front of a door or across a stair.
  const SNAP = 300;
  const snapOf = (vals: number[]) => {
    const count = new Map<number, number>();
    vals.forEach((v) => count.set(R(v), (count.get(R(v)) ?? 0) + 1));
    const sorted = [...count.keys()].sort((p, q) => p - q);
    const map = new Map<number, number>();
    let group: number[] = [];
    const flush = () => {
      // the line most rooms agree on wins
      const best = [...group].sort((p, q) => count.get(q)! - count.get(p)! || p - q)[0];
      group.forEach((g) => map.set(g, best));
      group = [];
    };
    for (const v of sorted) {
      if (group.length && (v - group[group.length - 1] > SNAP || v - group[0] > SNAP * 1.5)) flush();
      group.push(v);
    }
    if (group.length) flush();
    return (v: number) => map.get(R(v)) ?? R(v);
  };
  const allRooms = floors.flatMap((fl) => fl.rooms);
  const sx = snapOf(allRooms.flatMap((rm) => [rm.x, rm.x + rm.w]));
  const sy = snapOf(allRooms.flatMap((rm) => [rm.y, rm.y + rm.d]));
  const lined = (rm: Room): Rect => ({ x0: sx(rm.x), x1: sx(rm.x + rm.w), y0: sy(rm.y), y1: sy(rm.y + rm.d) });
  // Two rooms read overlapping (a lobby reaching into the stair): the bigger one is cut back to the
  // smaller one's edge, on the side where they overlap least, so both keep their walls and doors.
  const trimmedRect = new Map<Room, Rect>();
  floors.forEach((fl) => {
    const list = fl.rooms.filter((rm) => roomKind(rm) !== 'terrace');
    list.forEach((rm) => trimmedRect.set(rm, lined(rm)));
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = trimmedRect.get(list[i])!, b = trimmedRect.get(list[j])!;
        const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        if (ox <= 50 || oy <= 50) continue;
        const area = (r: Rect) => (r.x1 - r.x0) * (r.y1 - r.y0);
        const [big, small, bigRoom, smallRoom] = area(a) >= area(b) ? [a, b, list[i], list[j]] : [b, a, list[j], list[i]];
        const next = { ...big };
        if (ox <= oy) {
          if (big.x0 < small.x0) next.x1 = small.x0;
          else next.x0 = small.x1;
        } else if (big.y0 < small.y0) next.y1 = small.y0;
        else next.y0 = small.y1;
        // only a small cut: a room mostly inside another is a reading error to fix by hand
        if ((next.x1 - next.x0) * (next.y1 - next.y0) < area(big) * 0.6 || next.x1 <= next.x0 || next.y1 <= next.y0) continue;
        trimmedRect.set(bigRoom, next);
        warnings.push(`${fl.name}: "${bigRoom.name}" overlapped "${smallRoom.name}" by ${((ox * oy) / 1e6).toFixed(1)} m² and was cut back to its wall — check both rooms against the drawing.`);
      }
  });
  const rectOf = (rm: Room): Rect => trimmedRect.get(rm) ?? lined(rm);
  const tooSmall = (rm: Room) => {
    const r = rectOf(rm);
    return r.x1 - r.x0 < SNAP || r.y1 - r.y0 < SNAP;
  };
  let snapped = 0;
  allRooms.forEach((rm) => {
    const r = lined(rm);
    if (r.x0 !== R(rm.x) || r.x1 !== R(rm.x + rm.w) || r.y0 !== R(rm.y) || r.y1 !== R(rm.y + rm.d)) snapped++;
  });
  if (snapped) warnings.push(`${snapped} room${snapped === 1 ? '' : 's'} had an edge less than ${SNAP} mm from another room's wall and were lined up with it (one wall instead of two) — check the room sizes.`);
  const merge = (ivs: Iv[]) =>
    [...ivs]
      .sort((p, q) => p[0] - q[0])
      .reduce<Iv[]>((out, iv) => {
        const last = out[out.length - 1];
        if (last && iv[0] <= last[1] + 1) last[1] = Math.max(last[1], iv[1]);
        else out.push([iv[0], iv[1]]);
        return out;
      }, []);
  /** The room edges as intervals per line: horizontal (along X, keyed by Y) and vertical (along Y, keyed by X). */
  const edgesOf = (list: Rect[]) => {
    const h = new Map<number, Iv[]>();
    const v = new Map<number, Iv[]>();
    const add = (m: Map<number, Iv[]>, k: number, a: number, b: number) => m.set(k, [...(m.get(k) ?? []), [Math.min(a, b), Math.max(a, b)]]);
    for (const r of list) {
      add(h, r.y0, r.x0, r.x1);
      add(h, r.y1, r.x0, r.x1);
      add(v, r.x0, r.y0, r.y1);
      add(v, r.x1, r.y0, r.y1);
    }
    return { h, v };
  };
  /** How much of [a, b] on a line is covered by these intervals (mm). */
  const covered = (ivs: Iv[] | undefined, a: number, b: number) => (ivs ?? []).reduce((s, [p, q]) => s + Math.max(0, Math.min(b, q) - Math.max(a, p)), 0);
  /**
   * One floor's frame: columns at the ends and crossings of the room edges (more along long ones),
   * and the pieces between columns. A piece carries a wall only when it is on an edge of a closed
   * room; open spaces (parking, verandah) get columns and beams but no walls of their own.
   */
  const planOf = (frame: Room[], closed: Room[]) => {
    const frameRects = frame.map(rectOf);
    const crossing = new Set<string>();
    const { h: hRaw, v: vRaw } = edgesOf(frameRects);
    const { h: hWall, v: vWall } = edgesOf(closed.map(rectOf));
    const lines: Line[] = [
      ...[...hRaw].flatMap(([y, ivs]) => merge(ivs).map(([a, b]) => ({ axis: 'x' as const, at: y, a, b }))),
      ...[...vRaw].flatMap(([x, ivs]) => merge(ivs).map(([a, b]) => ({ axis: 'y' as const, at: x, a, b }))),
    ];
    const stops = lines.map((ln) => {
      const at = new Set([ln.a, ln.b]);
      for (const o of lines) {
        if (o.axis === ln.axis) continue;
        if (o.at >= ln.a - 1 && o.at <= ln.b + 1 && ln.at >= o.a - 1 && ln.at <= o.b + 1) at.add(o.at);
      }
      const sorted = [...at].sort((p, q) => p - q);
      const out: number[] = [sorted[0]];
      for (let i = 1; i < sorted.length; i++) {
        const gap = sorted[i] - sorted[i - 1];
        const n = Math.ceil(gap / maxSpan - 1e-9);
        for (let k = 1; k < n; k++) out.push(Math.round(sorted[i - 1] + (gap * k) / n));
        out.push(sorted[i]);
      }
      return out;
    });
    const points = new Map<string, { x: number; y: number }>();
    lines.forEach((ln, i) => stops[i].forEach((t) => {
      const p = ln.axis === 'x' ? { x: t, y: ln.at } : { x: ln.at, y: t };
      points.set(`${p.x},${p.y}`, p);
    }));
    const pts = [...points.values()].sort((p, q) => p.y - q.y || p.x - q.x);
    const pieces: Piece[] = [];
    lines.forEach((ln, i) => {
      for (let k = 0; k + 1 < stops[i].length; k++) {
        const half = (ln.axis === 'x' ? col!.w : col!.d) / 2;
        const a = stops[i][k] + half;
        const b = stops[i][k + 1] - half;
        if (b - a <= 10) continue;
        const c0 = stops[i][k], c1 = stops[i][k + 1];
        // no wall through the middle of a room (two rooms read overlapping): nothing to separate there
        const m = (c0 + c1) / 2;
        const [p1, p2] = ln.axis === 'x' ? [[m, ln.at - 150], [m, ln.at + 150]] : [[ln.at - 150, m], [ln.at + 150, m]];
        const through = frameRects.some((r) => [p1, p2].every(([x, y]) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1));
        if (through) crossing.add(frame[frameRects.findIndex((r) => [p1, p2].every(([x, y]) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1))].name);
        const wall = !through && covered((ln.axis === 'x' ? hWall : vWall).get(ln.at), c0, c1) >= (c1 - c0) / 2;
        pieces.push({ axis: ln.axis, at: ln.at, a, b, wall });
      }
    });
    return { pts, pieces, crossing };
  };
  const kinds = floors.map((fl, k) => {
    fl.rooms.filter(tooSmall).forEach((rm) => warnings.push(`${fl.name}: "${rm.name}" is narrower than ${SNAP} mm after lining up the walls and was left out.`));
    const live = fl.rooms.filter((rm) => roomKind(rm) !== 'terrace' && !tooSmall(rm));
    // a balcony on the ground floor is just an open space (sit-out / porch)
    const balcony = k === 0 ? [] : live.filter((rm) => roomKind(rm) === 'balcony');
    const frame = live.filter((rm) => !balcony.includes(rm));
    const closed = frame.filter((rm) => roomKind(rm) === 'room');
    return { frame, closed, balcony };
  });
  const plans = floors.map((_, k) => planOf(kinds[k].frame, kinds[k].closed));
  floors.forEach((fl, k) => {
    if (plans[k].crossing.size)
      warnings.push(`${fl.name}: other rooms' edges cross ${[...plans[k].crossing].map((n) => `"${n}"`).join(', ')} — no wall is built through ${plans[k].crossing.size === 1 ? 'it' : 'them'}; check for overlapping rooms.`);
    if (!plans[k].pts.length) errors.push(`${fl.name}: every room is a terrace / balcony — add at least one room or open space with columns.`);
  });
  if (errors.length) return fail();
  const allPts = plans.flatMap((p) => p.pts);

  // ---- checks for a plan that was probably read wrong ----
  floors.forEach((fl, k) => {
    if (fl.mumty) return;
    const list = fl.rooms.filter((rm) => roomKind(rm) !== 'terrace');
    const rs = list.map(rectOf);
    for (let i = 0; i < rs.length; i++)
      for (let j = i + 1; j < rs.length; j++) {
        const ov = Math.max(0, Math.min(rs[i].x1, rs[j].x1) - Math.max(rs[i].x0, rs[j].x0)) * Math.max(0, Math.min(rs[i].y1, rs[j].y1) - Math.max(rs[i].y0, rs[j].y0));
        if (ov > 200_000) warnings.push(`${fl.name}: "${list[i].name}" and "${list[j].name}" overlap by ${(ov / 1e6).toFixed(1)} m² — check their X / Y and sizes.`);
      }
    const frame = kinds[k].frame.map(rectOf);
    if (frame.length > 1) {
      const area = frame.reduce((s, r) => s + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
      const box = (Math.max(...frame.map((r) => r.x1)) - Math.min(...frame.map((r) => r.x0))) * (Math.max(...frame.map((r) => r.y1)) - Math.min(...frame.map((r) => r.y0)));
      if (area < box * 0.85) warnings.push(`${fl.name}: the rooms cover only ${Math.round((area / box) * 100)} % of the building outline — a room, passage or open space may be missing (fine for an L-shaped plan).`);
    }
    if (k > 0 && !floors[k - 1].mumty) {
      const below = kinds[k - 1].frame.map(rectOf);
      const out = kinds[k].frame
        .map(rectOf)
        .filter((r) => r.x0 < Math.min(...below.map((b) => b.x0)) - 600 || r.x1 > Math.max(...below.map((b) => b.x1)) + 600 || r.y0 < Math.min(...below.map((b) => b.y0)) - 600 || r.y1 > Math.max(...below.map((b) => b.y1)) + 600);
      if (out.length) warnings.push(`${fl.name}: ${out.length} room${out.length === 1 ? '' : 's'} stick${out.length === 1 ? 's' : ''} out more than 600 mm past the floor below — check the X / Y origin of this floor (or mark it as a balcony).`);
    }
  });

  const prefix = spec.modelId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10) || 'MDL';
  const bId = `BLD-${prefix}`;
  const cx = (Math.min(...allPts.map((p) => p.x)) + Math.max(...allPts.map((p) => p.x))) / 2;
  const cy = (Math.min(...allPts.map((p) => p.y)) + Math.max(...allPts.map((p) => p.y))) / 2;
  const omit = new Set(spec.omit ?? []);
  const boxes: (FreeElement & { level: string })[] = [];
  const footTop = -spec.foundationDepth + foot!.t;
  const along = (pc: Pick<Piece, 'axis' | 'at' | 'a' | 'b'>, len: number, thick: number, z: number, h: number, mid = (pc.a + pc.b) / 2) =>
    pc.axis === 'x' ? { x: mid, y: pc.at, z, l: len, w: thick, h } : { x: pc.at, y: mid, z, l: thick, w: len, h };
  /** The outline of a floor's columns (outer faces), grown by `grow` mm. */
  const outline = (pts: { x: number; y: number }[], grow: number) => ({
    minX: Math.min(...pts.map((p) => p.x)) - col!.w / 2 - grow,
    maxX: Math.max(...pts.map((p) => p.x)) + col!.w / 2 + grow,
    minY: Math.min(...pts.map((p) => p.y)) - col!.d / 2 - grow,
    maxY: Math.max(...pts.map((p) => p.y)) + col!.d / 2 + grow,
  });
  const inside = (rs: Rect[], x: number, y: number) => rs.some((r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1);
  type Flight = FreeElement & { level: string; steps: number; up: '+x' | '-x' | '+y' | '-y' };
  const flights: Flight[] = [];
  /** The mumty door: in its wall nearest the middle of the building (towards the terrace). */
  const mumtyDoor = (ps: Piece[]): RoomOpening[] => {
    const mid = (pc: Piece) => (pc.axis === 'x' ? { x: (pc.a + pc.b) / 2, y: pc.at } : { x: pc.at, y: (pc.a + pc.b) / 2 });
    const best = ps
      .filter((pc) => pc.b - pc.a >= 1000)
      .sort((p, q) => Math.hypot(mid(p).x - cx, mid(p).y - cy) - Math.hypot(mid(q).x - cx, mid(q).y - cy))[0];
    return best ? [{ type: 'door', ...mid(best), width: 900, height: 2100, sill: 0 }] : [];
  };
  /** The level a roof slab belongs to: the floor above it, or the roof. */
  const roofLevelOf = (k: number) => (k === floors.length - 1 ? 'RF' : floors[k + 1].level);

  floors.forEach((fl, k) => {
    const { pts, pieces } = plans[k];
    const t = fl.tag;
    const frameRects = kinds[k].frame.map(rectOf);
    // ---- columns (footings under the ground-floor ones); an upper column starts on the slab below ----
    pts.forEach((p, i) => {
      if (k === 0) boxes.push({ code: `F${i + 1}`, type: 'footing', x: p.x, y: p.y, z: -spec.foundationDepth, l: foot!.w, w: foot!.d, h: foot!.t, level: 'FDN' });
      const z = k === 0 ? footTop : fl.base;
      boxes.push({ code: `${t}C${i + 1}`, type: 'column', x: p.x, y: p.y, z, l: col!.w, w: col!.d, h: fl.top - z, level: fl.level });
    });
    if (k > 0) {
      const below = new Set(plans[k - 1].pts.map((p) => `${p.x},${p.y}`));
      const floating = pts.filter((p) => !below.has(`${p.x},${p.y}`)).length;
      if (floating) warnings.push(`${fl.name}: ${floating} column${floating === 1 ? ' does' : 's do'} not stand on a column of the floor below (resting on a beam) — check with the structural drawing.`);
    }

    // ---- beams and walls between neighbouring columns (no walls on the open sides of parking / verandah) ----
    const wallTop = spec.roofBeam.enabled ? fl.top - spec.roofBeam.h : fl.top;
    pieces.forEach((pc, i) => {
      const len = pc.b - pc.a;
      if (k === 0 && spec.plinthBeam.enabled) boxes.push({ code: `PB${i + 1}`, type: 'beam', ...along(pc, len, spec.plinthBeam.w, -spec.plinthBeam.h, spec.plinthBeam.h), level: 'GF' });
      if (spec.roofBeam.enabled) boxes.push({ code: `${t}RB${i + 1}`, type: 'beam', ...along(pc, len, spec.roofBeam.w, fl.top - spec.roofBeam.h, spec.roofBeam.h), level: fl.level });
      if (pc.wall && spec.walls.enabled && wallTop > fl.base) boxes.push({ code: `${t}W${i + 1}`, type: 'wall', ...along(pc, len, spec.walls.t, fl.base, wallTop - fl.base), level: fl.level });
    });

    // ---- doors / windows in the wall piece they sit on, with lintels and chhajjas ----
    const wallPieces = pieces.filter((pc) => pc.wall);
    const outside = [...frameRects, ...kinds[k].balcony.map(rectOf)];
    const named = (n: string) => {
      const key = n.trim().toLowerCase();
      // balconies and terraces too: a door may open onto them
      return fl.rooms.find((rm) => !tooSmall(rm) && rm.name.trim().toLowerCase() === key);
    };
    /**
     * The wall an opening goes in when it says which two spaces it joins: a piece on the edge both
     * rooms share (or, for "outside", on an edge of the room with nothing built beyond it), at the
     * point nearest the opening's x / y. Null when the opening does not name its rooms.
     */
    type Spot = { pc: Piece; at: number; d: number };
    const onSharedWall = (o: RoomOpening, ps: Piece[], label: string): Spot | null | 'skip' => {
      const [n1, n2] = o.between ?? [];
      if (!n1?.trim()) return null;
      const out = (n: string | undefined) => !n?.trim() || /^outside$/i.test(n.trim());
      // "outside" may be given first
      const [first, second] = out(n1) && !out(n2) ? [n2!, n1] : [n1, n2];
      const A = named(first);
      const B = out(second) ? null : named(second!);
      const pair = `"${first.trim()}" and ${out(second) ? 'outside' : `"${second!.trim()}"`}`;
      if (!A || (!out(second) && !B)) {
        warnings.push(`${label}: no room named ${!A ? `"${first.trim()}"` : `"${second!.trim()}"`} on this floor — placed by its X / Y.`);
        return null;
      }
      const ra = rectOf(A);
      const rb = B ? rectOf(B) : null;
      // the stretch of the piece that lies along this room's side
      const span = (pc: Piece, r: Rect): Iv | null => {
        const onLine = pc.axis === 'x' ? Math.abs(pc.at - r.y0) < 1 || Math.abs(pc.at - r.y1) < 1 : Math.abs(pc.at - r.x0) < 1 || Math.abs(pc.at - r.x1) < 1;
        const [lo, hi] = pc.axis === 'x' ? [Math.max(pc.a, r.x0), Math.min(pc.b, r.x1)] : [Math.max(pc.a, r.y0), Math.min(pc.b, r.y1)];
        return onLine && hi - lo > 300 ? [lo, hi] : null;
      };
      const opensOut = (pc: Piece) => {
        const m = (pc.a + pc.b) / 2;
        const side = (d: number): [number, number] => (pc.axis === 'x' ? [m, pc.at + d] : [pc.at + d, m]);
        const [p, q] = [side(-150), side(150)];
        const inA = (x: number, y: number) => x > ra.x0 && x < ra.x1 && y > ra.y0 && y < ra.y1;
        return (inA(...p) && !inside(outside, ...q)) || (inA(...q) && !inside(outside, ...p));
      };
      const cands = ps
        .map((pc) => {
          let iv = span(pc, ra);
          if (iv && rb) {
            const jv = span(pc, rb);
            iv = jv && Math.min(iv[1], jv[1]) - Math.max(iv[0], jv[0]) > 300 ? [Math.max(iv[0], jv[0]), Math.min(iv[1], jv[1])] : null;
          } else if (iv && !opensOut(pc)) iv = null;
          if (!iv) return null;
          const along = pc.axis === 'x' ? o.x : o.y;
          const at = Math.min(Math.max(along, iv[0] + Math.min(o.width, iv[1] - iv[0]) / 2), iv[1] - Math.min(o.width, iv[1] - iv[0]) / 2);
          const d = Math.hypot(along - at, (pc.axis === 'x' ? o.y : o.x) - pc.at);
          return { pc, at, d };
        })
        .filter((c): c is { pc: Piece; at: number; d: number } => !!c)
        .sort((p, q) => p.d - q.d);
      if (!cands.length) {
        // only an inside wall of one of the two rooms, near its X / Y — never an outside wall or another room's wall
        const interior = (pc: Piece) => {
          const m = (pc.a + pc.b) / 2;
          return [-150, 150].every((d) => (pc.axis === 'x' ? inside(outside, m, pc.at + d) : inside(outside, pc.at + d, m)));
        };
        const own: Spot | undefined = ps
          .filter((pc) => rb && (span(pc, ra) || span(pc, rb)) && interior(pc))
          .map((pc) => ({ pc, at: pc.axis === 'x' ? o.x : o.y, d: Math.abs((pc.axis === 'x' ? o.y : o.x) - pc.at) }))
          .filter(({ pc, at, d }) => d <= 450 && at >= pc.a - 1 && at <= pc.b + 1)
          .sort((p, q) => p.d - q.d)[0];
        warnings.push(
          own
            ? `${label}: ${pair} share no wall — placed by its X / Y in a wall of ${pair}; check the rooms or the opening.`
            : `${label}: ${pair} share no wall and its X / Y is not on a wall of either — not built; fix the rooms or "Between".`,
        );
        return own ?? 'skip';
      }
      if (cands[0].d > 600) warnings.push(`${label} was moved ${(cands[0].d / 1000).toFixed(1)} m to the wall between ${pair}.`);
      return cands[0];
    };
    let nd = 0, nw = 0;
    const openings = fl.mumty ? mumtyDoor(wallPieces) : fl.openings;
    openings.forEach((o, i) => {
      if (!spec.walls.enabled) return;
      const label = `${k ? `${fl.name}: ` : ''}${o.type === 'door' ? 'Door' : 'Window'} ${i + 1} at ${Math.round(o.x)} / ${Math.round(o.y)} mm`;
      if (!pos(o.width) || !pos(o.height)) return errors.push(`${label}: width and height must be positive (mm).`);
      const shared = onSharedWall(o, wallPieces, label);
      if (shared === 'skip') return;
      const near = shared ??
        wallPieces
          .map((pc) => {
            const at = pc.axis === 'x' ? o.x : o.y;
            const d = Math.abs((pc.axis === 'x' ? o.y : o.x) - pc.at);
            return { pc, at, d };
          })
          .filter(({ pc, at, d }) => d <= 450 && at >= pc.a - 1 && at <= pc.b + 1)
          .sort((p, q) => p.d - q.d)[0];
      if (!near) return warnings.push(`${label} is not on a wall between two columns — add it by hand.`);
      const { pc } = near;
      const width = Math.min(o.width, pc.b - pc.a);
      const mid = Math.min(Math.max(near.at, pc.a + width / 2), pc.b - width / 2);
      const sill = o.type === 'door' ? 0 : Math.max(o.sill, 0);
      const height = Math.min(o.height, wallTop - fl.base - sill);
      if (height <= 0) return warnings.push(`${label} does not fit under the roof beam — check its sill and height.`);
      const code = `${t}${o.type === 'door' ? `D${++nd}` : `WN${++nw}`}`;
      if (o.type === 'door') {
        const lo = mid - width / 2, hi = mid + width / 2;
        const block = wallPieces.find((q) => q !== pc && q.axis === pc.axis && Math.abs(q.at - pc.at) > 50 && Math.abs(q.at - pc.at) < 900 && Math.min(q.b, hi) - Math.max(q.a, lo) > width / 2);
        if (block) warnings.push(`${code}: a wall stands ${Math.round(Math.abs(block.at - pc.at))} mm in front of this door — check the rooms on both sides of it.`);
      }
      boxes.push({ code, type: o.type, ...along(pc, width, spec.walls.t + 20, fl.base + sill, height, mid), level: fl.level });
      const lintelTop = sill + height + spec.lintel.h;
      if (spec.lintel.enabled && lintelTop <= wallTop - fl.base) {
        const lo = Math.max(mid - width / 2 - spec.lintel.bearing, pc.a);
        const hi = Math.min(mid + width / 2 + spec.lintel.bearing, pc.b);
        boxes.push({ code: `L-${code}`, type: 'lintel', ...along(pc, hi - lo, spec.walls.t, fl.base + sill + height, spec.lintel.h, (lo + hi) / 2), level: fl.level });
      }
      // chhajja over an opening in an outside wall (nothing built on one side of it)
      if (spec.chhajja.enabled && (o.type === 'window' || spec.chhajja.overDoors) && pos(spec.chhajja.projection) && pos(spec.chhajja.t)) {
        const probe = (side: number) => (pc.axis === 'x' ? inside(outside, mid, pc.at + side * 300) : inside(outside, pc.at + side * 300, mid));
        const [neg, posSide] = [probe(-1), probe(1)];
        if (neg !== posSide) {
          const dir = posSide ? -1 : 1;
          const at = pc.at + dir * (spec.walls.t / 2 + spec.chhajja.projection / 2);
          const z = fl.base + Math.min(spec.lintel.enabled ? lintelTop : sill + height, wallTop - fl.base) - spec.chhajja.t;
          const len = width + 300;
          boxes.push({ code: `CH-${code}`, type: 'chhajja', ...along({ ...pc, at }, len, spec.chhajja.projection, z, spec.chhajja.t, mid), level: fl.level });
        }
      }
    });

    // ---- staircase: a dog-legged stair (two flights and a mid landing) in every stair room, up to the next floor / the roof ----
    if (!fl.mumty)
      fl.rooms.forEach((rm, j) => {
        if (!isStair(rm)) return;
        const to = k + 1 < floors.length ? floors[k + 1].base : fl.top + slabT;
        const rise = to - fl.base;
        const ht = spec.walls.enabled ? spec.walls.t / 2 : 0;
        const sr = rectOf(rm);
        const [x0, x1, y0, y1] = [sr.x0 + ht, sr.x1 - ht, sr.y0 + ht, sr.y1 - ht];
        const alongY = y1 - y0 >= x1 - x0;
        const long = alongY ? y1 - y0 : x1 - x0;
        const half = (alongY ? x1 - x0 : y1 - y0) / 2;
        const steps = Math.max(2, Math.round(rise / 2 / 165));
        // the landing is as wide as a flight when the room is long enough, but never less than 900 mm,
        // so the treads get as close to 250 mm as the room allows
        const landing = Math.max(900, Math.min(half, long - steps * 250, long * 0.4));
        const run = long - landing;
        const where = `${fl.name}, ${rm.name.trim() || `room ${j + 1}`}`;
        if (run < 1200 || half < 600) return warnings.push(`${where}: the room is too small for a dog-legged stair — add the stair by hand.`);
        if (run / steps < 230) warnings.push(`${where}: treads come out at only ${Math.round(run / steps)} mm (room ${Math.round(long)} mm long inside) — check the stair room size on the drawing.`);
        const code = `${t}ST${j + 1}`;
        const box = (a0: number, a1: number, b0: number, b1: number) =>
          alongY ? { x: (a0 + a1) / 2, y: (b0 + b1) / 2, l: a1 - a0, w: b1 - b0 } : { x: (b0 + b1) / 2, y: (a0 + a1) / 2, l: b1 - b0, w: a1 - a0 };
        // a = across the run (the two flights side by side), b = along the run
        const [a0, a1, b0] = alongY ? [x0, x1, y0] : [y0, y1, x0];
        flights.push({ code: `${code}-1`, type: 'slab', ...box(a0, a0 + half, b0, b0 + run), z: fl.base, h: rise / 2, steps, up: alongY ? '+y' : '+x', level: fl.level });
        boxes.push({ code: `${code}-LD`, type: 'slab', ...box(a0, a1, b0 + run, b0 + long), z: fl.base + rise / 2 - STAIR_WAIST, h: STAIR_WAIST, level: fl.level });
        flights.push({ code: `${code}-2`, type: 'slab', ...box(a0 + half, a1, b0, b0 + run), z: fl.base + rise / 2, h: rise / 2, steps, up: alongY ? '-y' : '-x', level: fl.level });
        warnings.push(`${where}: dog-legged stair, 2 × ${steps} risers of ${Math.round(rise / 2 / steps)} mm, tread ${Math.round(run / steps)} mm — check against the stair detail.`);
      });

    // ---- the slab over this floor: one slab, or one per room when the plan is not a full rectangle or a stair goes up through it ----
    if (spec.slab.enabled) {
      const stairs = fl.mumty ? [] : kinds[k].frame.filter(isStair);
      const parts = kinds[k].frame.filter((rm) => !stairs.includes(rm)).map(rectOf);
      const all = kinds[k].frame.map(rectOf);
      const area = all.reduce((s, r) => s + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
      const o0 = outline(pts, 0);
      const full = !stairs.length && area >= (o0.maxX - o0.minX - col!.w) * (o0.maxY - o0.minY - col!.d) * 0.99;
      const level = roofLevelOf(k);
      const grow = fl.mumty ? 150 : spec.slab.overhang;
      if (full) {
        const o = outline(pts, grow);
        boxes.push({ code: k === 0 ? 'SL-RF' : `${t}SL`, type: 'slab', x: (o.minX + o.maxX) / 2, y: (o.minY + o.maxY) / 2, z: fl.top, l: o.maxX - o.minX, w: o.maxY - o.minY, h: spec.slab.t, level });
      } else {
        const { h, v } = edgesOf(all);
        // an edge another room (or the stair opening) shares stops at the wall centre line; an outside edge reaches the wall face + overhang
        const side = (ivs: Iv[] | undefined, a: number, b: number, self: number) => (covered(ivs, a, b) - self >= (b - a) / 2 ? 0 : col!.w / 2 + grow);
        parts.forEach((r, i) => {
          const gx0 = side(v.get(r.x0), r.y0, r.y1, r.y1 - r.y0);
          const gx1 = side(v.get(r.x1), r.y0, r.y1, r.y1 - r.y0);
          const gy0 = side(h.get(r.y0), r.x0, r.x1, r.x1 - r.x0);
          const gy1 = side(h.get(r.y1), r.x0, r.x1, r.x1 - r.x0);
          const [x0, x1, y0, y1] = [r.x0 - gx0, r.x1 + gx1, r.y0 - gy0, r.y1 + gy1];
          boxes.push({ code: `${k === 0 ? 'SL-RF' : `${t}SL`}-${i + 1}`, type: 'slab', x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: fl.top, l: x1 - x0, w: y1 - y0, h: spec.slab.t, level });
        });
      }
    }

    // ---- balconies: a cantilever slab at floor level with a railing wall on its open edges ----
    kinds[k].balcony.forEach((rm, j) => {
      const r = rectOf(rm);
      const bt = slabT || 125;
      const code = `${t}BAL${j + 1}`;
      boxes.push({ code, type: 'slab', x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, z: fl.base - bt, l: r.x1 - r.x0, w: r.y1 - r.y0, h: bt, level: fl.level });
      const rt = pp?.t ?? 115;
      const rh = pp?.h ?? 1000;
      const { h, v } = edgesOf(frameRects);
      let n = 0;
      const rail = (axis: 'x' | 'y', at: number, a: number, b: number, shared: number) => {
        if (shared >= (b - a) / 2 || b - a < 300) return;
        boxes.push({ code: `${code}-R${++n}`, type: 'wall', ...along({ axis, at, a, b }, b - a, rt, fl.base, rh), level: fl.level });
      };
      const inset = rt / 2;
      rail('x', r.y0 + inset, r.x0, r.x1, covered(h.get(r.y0), r.x0, r.x1));
      rail('x', r.y1 - inset, r.x0, r.x1, covered(h.get(r.y1), r.x0, r.x1));
      rail('y', r.x0 + inset, r.y0 + rt, r.y1 - rt, covered(v.get(r.x0), r.y0, r.y1));
      rail('y', r.x1 - inset, r.y0 + rt, r.y1 - rt, covered(v.get(r.x1), r.y0, r.y1));
    });

    // ---- parapet on the open edges of this slab (the floor or mumty above covers the rest) ----
    if (spec.slab.enabled && pp?.enabled && !fl.mumty) {
      const o = outline(pts, spec.slab.overhang);
      const up = plans[k + 1] ? outline(plans[k + 1].pts, 0) : null;
      const near = spec.slab.overhang + col!.w + 300;
      const half = pp.t / 2;
      let n = 0;
      const edge = (axis: 'x' | 'y', at: number, lo: number, hi: number, cover: Iv | null) => {
        // a covered stretch that nearly reaches the slab end covers it to the end (no stub of parapet on the overhang)
        const c = cover && ([cover[0] - lo <= near ? lo : cover[0], hi - cover[1] <= near ? hi : cover[1]] as Iv);
        const parts: Iv[] = c ? [[lo, Math.min(hi, c[0])], [Math.max(lo, c[1]), hi]] : [[lo, hi]];
        for (const [a, b] of parts) {
          if (b - a < 300) continue;
          boxes.push({ code: `${t}PP${++n}`, type: 'wall', ...along({ axis, at, a, b }, b - a, pp.t, fl.top + spec.slab.t, pp.h), level: roofLevelOf(k) });
        }
      };
      edge('x', o.minY + half, o.minX, o.maxX, up && up.minY - o.minY <= near ? [up.minX, up.maxX] : null);
      edge('x', o.maxY - half, o.minX, o.maxX, up && o.maxY - up.maxY <= near ? [up.minX, up.maxX] : null);
      edge('y', o.minX + half, o.minY + pp.t, o.maxY - pp.t, up && up.minX - o.minX <= near ? [up.minY, up.maxY] : null);
      edge('y', o.maxX - half, o.minY + pp.t, o.maxY - pp.t, up && o.maxX - up.maxX <= near ? [up.minY, up.maxY] : null);
    }
  });
  if (errors.length) return fail();
  const roofTop = floors[floors.length - 1].top;

  const kept = boxes.filter((b) => !omit.has(b.code));
  const sum = emptySummary();
  const refs: Record<string, ElementRef> = {};
  const elements = kept.map(({ level, ...b }) => {
    const id = `${prefix}-R-${b.code}`;
    refs[id] = { kind: 'gen', code: b.code };
    return { ...boxElement(b, id, bId, cx, cy, spec.steel, sum), levelId: level };
  });
  for (const fl of flights.filter((x) => !omit.has(x.code))) {
    const id = `${prefix}-R-${fl.code}`;
    refs[id] = { kind: 'gen', code: fl.code };
    elements.push(stairElement(fl, id, bId, cx, cy, spec.steel, sum));
  }

  // elements added by hand, measured from the model centre like on the other templates
  const extras = spec.extraElements ?? [];
  if (extras.length) {
    errors.push(...freeErrors(extras, 'Added element', new Set(elements.map((e) => e.code))));
    if (errors.length) return fail();
    extras.forEach((x, i) => {
      const id = `${prefix}-X-${x.code.trim().replace(/[^A-Za-z0-9_.-]+/g, '_')}`;
      refs[id] = { kind: 'extra', index: i };
      elements.push(boxElement(x, id, bId, 0, 0, spec.steel, sum));
    });
    warnings.push(`${extras.length} element${extras.length === 1 ? ' was' : 's were'} added by hand — check their position and size against the drawing.`);
  }
  // doors / windows cut their wall, whether made from the rooms or by hand (both in plan mm here)
  cutOpenings([...kept, ...extras.map((x) => ({ ...x, x: x.x + cx, y: x.y + cy }))], elements, sum);
  const floorLevels = floors.slice(1).filter((fl) => !fl.mumty).map((fl) => ({ id: fl.level, name: fl.name, elevation: mm(fl.base) }));
  return finishModel(spec, { elements, sum, errors, warnings, refs, bId, foundation: -mm(spec.foundationDepth), roof: mm(roofTop), removed: omit.size, floorLevels });
}

/** A model's elements as a free model (to change anything the templates cannot). Walls lose their cut-outs. */
export function toFreeElements(doc: ModelDocument): FreeElement[] {
  const n = (m: number) => Math.round(m * 1000) + 0;
  return doc.elements.map((e) => ({
    code: e.code,
    type: e.type,
    x: n(e.geometry.position[0]),
    y: n(-e.geometry.position[2]),
    z: n(e.geometry.position[1] - e.geometry.size[1] / 2),
    l: n(e.geometry.size[0]),
    w: n(e.geometry.size[2]),
    h: n(e.geometry.size[1]),
  }));
}


/**
 * The spec without the clicked element. Columns go with their footing (the grid point is
 * cleared); a wall goes with the doors / windows in it; the others are listed in spec.omit.
 */
export function removeElement(spec: BuilderSpec, ref: ElementRef): BuilderSpec {
  const omitWith = (...codes: string[]) => ({ ...spec, omit: [...new Set([...(spec.omit ?? []), ...codes])] });
  switch (ref.kind) {
    case 'column':
    case 'footing': {
      // the walls ending at this point change, so the doors / windows placed in them go too
      const point = `${gridLabel('X', ref.xi)}${gridLabel('Y', ref.yi)}`;
      return {
        ...spec,
        layout: spec.layout.map((row, y) => (y === ref.yi ? row.map((c, x) => (x === ref.xi ? '' : c)) : row)),
        openings: spec.openings.filter((o) => !o.wall.split('-').includes(point)),
      };
    }
    case 'opening':
      return { ...spec, openings: spec.openings.filter((_, i) => i !== ref.row) };
    case 'wall':
      return { ...omitWith(ref.code), openings: spec.openings.filter((o) => o.wall !== ref.wall) };
    case 'slab':
      return { ...spec, slab: { ...spec.slab, enabled: false } };
    case 'free':
      return { ...spec, freeElements: (spec.freeElements ?? []).filter((_, i) => i !== ref.index) };
    case 'extra':
      return { ...spec, extraElements: (spec.extraElements ?? []).filter((_, i) => i !== ref.index) };
    case 'gen':
      return omitWith(ref.code);
    default:
      return omitWith(ref.code);
  }
}

/**
 * Defaults: a single-bay security cabin like the "Typical Drawing of Security Cabin"
 * (3000 × 3000 inside). Walls are off; when switched on, the drawing's 230 mm walls, door D,
 * windows W, ventilator V, lintels and chhajjas are pre-filled.
 */
export function defaultSpec(): BuilderSpec {
  return {
    projectId: 'PMC-SEC-003',
    projectName: 'Security Cabin',
    location: '',
    modelId: 'SEC-CABIN',
    modelName: '',
    revision: 'R01',
    buildingName: 'Security Cabin',
    xSpans: [3230],
    ySpans: [3230],
    columnTypes: [{ code: 'C1', w: 300, d: 300, footing: 'F1' }],
    footingTypes: [{ code: 'F1', w: 1400, d: 1400, t: 300 }],
    layout: makeLayout(2, 2, 'C1'),
    foundationDepth: 1000,
    roofLevel: 3000,
    plinthBeam: { enabled: true, w: 230, h: 300 },
    roofBeam: { enabled: true, w: 230, h: 300 },
    slab: { enabled: true, t: 125, overhang: 450 },
    steel: { footing: 80, column: 180, beam: 150, slab: 90 },
    // Off by default: the model is the structural frame only. Ticking "Brick walls" adds walls,
    // and the door / window schedule and placements below (from the typical drawing) apply.
    walls: { enabled: false, t: 230, internal: false },
    openingTypes: [
      { mark: 'D', kind: 'door', w: 900, h: 2100, sill: 0 },
      { mark: 'D1', kind: 'door', w: 750, h: 2100, sill: 0 },
      { mark: 'W', kind: 'window', w: 1500, h: 1200, sill: 900 },
      { mark: 'V', kind: 'ventilator', w: 600, h: 450, sill: 1800 },
    ],
    openings: [
      { mark: 'D', wall: 'X1Y1-X2Y1', offset: null },
      { mark: 'W', wall: 'X1Y1-X1Y2', offset: null },
      { mark: 'W', wall: 'X2Y1-X2Y2', offset: null },
      { mark: 'V', wall: 'X1Y2-X2Y2', offset: null },
    ],
    lintel: { enabled: true, h: 150, bearing: 150 },
    chhajja: { enabled: true, projection: 450, t: 75, overDoors: true },
    drawingRefs: [],
  };
}

/** A new project: the default frame, but no project / model names, so nothing old is reused. */
export function blankSpec(): BuilderSpec {
  return { ...defaultSpec(), projectId: '', projectName: '', modelId: '', modelName: '', buildingName: '', location: '', revision: 'R01' };
}

/**
 * Fill fields that older saved specs (from before walls / openings existed) do not have.
 * Walls stay off; the default door / window placements that exist on its grid are pre-filled
 * for when the user switches walls on.
 */
export function withDefaults(spec: Partial<BuilderSpec>): BuilderSpec {
  const d = defaultSpec();
  const merged: BuilderSpec = {
    ...d,
    ...spec,
    walls: { ...d.walls, ...spec.walls },
    lintel: { ...d.lintel, ...spec.lintel },
    chhajja: { ...d.chhajja, ...spec.chhajja },
    openingTypes: spec.openingTypes ?? d.openingTypes,
    openings: spec.openings ?? [],
  };
  if (spec.openings === undefined) {
    const keys = new Set(wallOptions(merged).map((w) => w.key));
    merged.openings = d.openings.filter((o) => keys.has(o.wall));
  }
  return merged;
}

/** Walls the current grid / layout would generate, for the opening placement dropdown. */
export function wallOptions(spec: BuilderSpec): { key: string; label: string }[] {
  const nx = spec.xSpans.length + 1;
  const ny = spec.ySpans.length + 1;
  const has = (xi: number, yi: number) => !!(spec.layout[yi]?.[xi] ?? '').trim();
  const omitted = new Set(spec.omit ?? []);
  const boundary = kindOf(spec) === 'boundary';
  const internal = spec.walls.internal && !boundary;
  const out: { key: string; label: string }[] = [];
  for (let yi = 0; yi < ny; yi++) {
    if (!internal && yi !== 0 && yi !== ny - 1) continue;
    const row = Array.from({ length: nx }, (_, xi) => xi).filter((xi) => has(xi, yi));
    row.slice(0, -1).forEach((xi, i) => {
      if (boundary && row[i + 1] - xi !== 1) return;
      const key = `${gridLabel('X', xi)}${gridLabel('Y', yi)}-${gridLabel('X', row[i + 1])}${gridLabel('Y', yi)}`;
      out.push({ key, label: `${key} · along X on line ${gridLabel('Y', yi)}` });
    });
  }
  for (let xi = 0; xi < nx; xi++) {
    if (!internal && xi !== 0 && xi !== nx - 1) continue;
    const line = Array.from({ length: ny }, (_, yi) => yi).filter((yi) => has(xi, yi));
    line.slice(0, -1).forEach((yi, i) => {
      if (boundary && line[i + 1] - yi !== 1) return;
      const key = `${gridLabel('X', xi)}${gridLabel('Y', yi)}-${gridLabel('X', xi)}${gridLabel('Y', line[i + 1])}`;
      out.push({ key, label: `${key} · along Y on line ${gridLabel('X', xi)}` });
    });
  }
  return out.filter((w) => !omitted.has(`W-${w.key}`));
}

/**
 * Where an opening can sit on its wall, in mm measured from the wall's first grid point (the
 * same unit as OpeningPlacement.offset): its centred position and the allowed min / max so the
 * opening stays between the two column faces. null when the wall, columns or mark are unknown.
 */
export function openingRange(spec: BuilderSpec, placement: Pick<OpeningPlacement, 'mark' | 'wall'>) {
  const m = /^X(\d+)Y(\d+)-X(\d+)Y(\d+)$/.exec(placement.wall);
  const ot = spec.openingTypes.find((o) => o.mark.trim() === placement.mark.trim());
  if (!m || !ot || !(ot.w > 0)) return null;
  const [ax, ay, bx, by] = m.slice(1).map((n) => Number(n) - 1);
  const alongX = ay === by;
  if (alongX === (ax === bx)) return null;
  const spans = alongX ? spec.xSpans : spec.ySpans;
  const [i0, i1] = alongX ? [ax, bx] : [ay, by];
  if (i1 <= i0 || i1 > spans.length) return null;
  const dist = spans.slice(i0, i1).reduce((a, b) => a + b, 0);
  const col = (xi: number, yi: number) => spec.columnTypes.find((c) => c.code.trim() === (spec.layout[yi]?.[xi] ?? '').trim());
  const ca = col(ax, ay);
  const cb = col(bx, by);
  if (!ca || !cb) return null;
  const halfA = (alongX ? ca.w : ca.d) / 2;
  const halfB = (alongX ? cb.w : cb.d) / 2;
  const min = Math.ceil(halfA + ot.w / 2);
  const max = Math.floor(dist - halfB - ot.w / 2);
  return { centre: Math.round((halfA + dist - halfB) / 2), min, max, fits: max >= min };
}
