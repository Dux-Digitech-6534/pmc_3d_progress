import { kindOf, type BuilderSpec, type Room, type RoomOpening } from './modelBuilder';

/**
 * Two AIs read the same sketch: where do their sizes differ? A wrong reading is rarely visible in
 * the 3D (a wall 1.5 m off still makes a tidy house), so every value they do not agree on is marked
 * for the user to look up on the sketch.
 */

export interface OtherReading {
  label: string;
  spec: BuilderSpec;
}
/** What another AI read for a value that differs. */
export interface OtherValue {
  label: string;
  value: string;
}
export interface SpecDifferences {
  /** By the row of the sizes table: roofLevel, foundationDepth, column:<i>, footing:<i>, plinthBeam, roofBeam, slab, walls, room:<floor>:<i>. */
  rows: Record<string, OtherValue[]>;
  /** Differences that have no row in the table. */
  notes: string[];
  count: number;
}

/** Rounding (9 inch = 228.6 or 230) is not a difference. */
const PART_TOL = 10;
const ROOM_TOL = 30;
/** Doors and windows are seldom dimensioned along their wall: a hand's width is no difference, half a metre is. */
const PLACE_TOL = 400;
const NOT_READ = 'not read';

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const metres = (v: number) => (v / 1000).toFixed(2);
const size = (...v: number[]) => v.map((x) => Math.round(x)).join(' × ');
export const roomSize = (r: Pick<Room, 'w' | 'd'>) => `${metres(r.w)} × ${metres(r.d)}`;
/** "Porch (open)" and "PORCH" are the same room. */
const nameKey = (n: string) => n.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '');

const KIND = { building: 'a building on a column grid', rooms: 'a building with rooms', boundary: 'a compound wall', free: 'separate parts' } as const;

interface Floor {
  name: string;
  height?: number;
  rooms: Room[];
  openings: RoomOpening[];
}
const floorsOf = (s: BuilderSpec): Floor[] => {
  const all: Floor[] = [
    { name: 'Ground floor', rooms: s.rooms ?? [], openings: s.roomOpenings ?? [] },
    ...(s.upperFloors ?? []).map((f) => ({ name: f.name, height: f.height, rooms: f.rooms, openings: f.roomOpenings })),
  ];
  // each AI may measure from another corner: count from the corner of the ground floor
  const x0 = all[0].rooms.length ? Math.min(...all[0].rooms.map((r) => r.x)) : 0;
  const y0 = all[0].rooms.length ? Math.min(...all[0].rooms.map((r) => r.y)) : 0;
  return all.map((f) => ({ ...f, rooms: f.rooms.map((r) => ({ ...r, x: r.x - x0, y: r.y - y0 })), openings: f.openings.map((o) => ({ ...o, x: o.x - x0, y: o.y - y0 })) }));
};

/** For each room of a: the index of the same room in b, by name, else by its place on the plan; -1 = none. */
function matchRooms(a: Room[], b: Room[]): number[] {
  const free = new Set(b.map((_, i) => i));
  const take = (i: number) => (i >= 0 && free.delete(i), i);
  const out = a.map((r) => take(b.findIndex((q, i) => free.has(i) && nameKey(q.name) === nameKey(r.name))));
  return out.map((m, i) => {
    if (m >= 0) return m;
    const cx = a[i].x + a[i].w / 2;
    const cy = a[i].y + a[i].d / 2;
    return take(b.findIndex((q, k) => free.has(k) && cx > q.x && cx < q.x + q.w && cy > q.y && cy < q.y + q.d));
  });
}

const openingSize = (o: RoomOpening) => `${size(o.width, o.height)}${o.type === 'window' ? `, sill ${Math.round(o.sill)}` : ''}`;
const openingName = (o: RoomOpening) => `${o.type === 'door' ? 'door' : 'window'}${o.between?.[0] ? ` ${o.between[0]} – ${o.between[1] || 'outside'}` : ''}`;
const apart = (a: RoomOpening, b: RoomOpening) => Math.hypot(a.x - b.x, a.y - b.y);
const sameSize = (a: RoomOpening, b: RoomOpening) =>
  near(a.width, b.width, ROOM_TOL) && near(a.height, b.height, ROOM_TOL) && (a.type === 'door' || near(a.sill, b.sill, ROOM_TOL));

export function compareSpecs(spec: BuilderSpec, others: OtherReading[]): SpecDifferences {
  const rows: Record<string, OtherValue[]> = {};
  const notes: string[] = [];
  const kind = kindOf(spec);

  for (const { label, spec: o } of others) {
    const row = (key: string, value: string) => (rows[key] ??= []).push({ label, value });
    const note = (text: string) => notes.push(text);
    if (kindOf(o) !== kind) {
      note(`${label} read the sketch as ${KIND[kindOf(o)]}, not as ${KIND[kind]}.`);
      continue;
    }
    if (kind === 'free') {
      const [n, m] = [spec.freeElements?.length ?? 0, o.freeElements?.length ?? 0];
      if (n !== m) note(`${n} parts here, ${m} in ${label}.`);
      continue;
    }

    // ---- members ----
    if (!near(spec.roofLevel, o.roofLevel, PART_TOL)) row('roofLevel', size(o.roofLevel));
    if (!near(spec.foundationDepth, o.foundationDepth, PART_TOL)) row('foundationDepth', size(o.foundationDepth));
    const types = <T extends { code: string; w: number; d: number }>(key: string, word: string, mine: T[], theirs: T[], thick: (t: T) => number[]) => {
      const byCode = (c: string) => theirs.find((t) => nameKey(t.code) === nameKey(c));
      mine.forEach((t, i) => {
        const q = byCode(t.code) ?? (mine.length === 1 && theirs.length === 1 ? theirs[0] : undefined);
        if (!q) return row(`${key}:${i}`, NOT_READ);
        // 230 × 350 and 350 × 230 are the same section
        const dims = (v: T) => [...[v.w, v.d].sort((x, y) => x - y), ...thick(v)];
        const theirDims = dims(q);
        if (dims(t).some((v, k) => !near(v, theirDims[k], PART_TOL))) row(`${key}:${i}`, size(q.w, q.d, ...thick(q)));
      });
      if (mine.length === 1 && theirs.length === 1) return;
      theirs.filter((q) => !mine.some((t) => nameKey(t.code) === nameKey(q.code))).forEach((q) => note(`${word} ${q.code} (${size(q.w, q.d, ...thick(q))}) is only in ${label}.`));
    };
    types('column', 'Column', spec.columnTypes, o.columnTypes, () => []);
    types('footing', 'Footing', spec.footingTypes, o.footingTypes, (f) => [f.t]);
    for (const [k, word] of [['plinthBeam', 'plinth beam'], ['roofBeam', kind === 'boundary' ? 'top beam' : 'roof beam']] as const) {
      if (spec[k].enabled && !o[k].enabled) row(k, NOT_READ);
      else if (!spec[k].enabled && o[k].enabled) note(`A ${word} ${size(o[k].w, o[k].h)} is only in ${label}.`);
      else if (spec[k].enabled && !(near(spec[k].w, o[k].w, PART_TOL) && near(spec[k].h, o[k].h, PART_TOL))) row(k, size(o[k].w, o[k].h));
    }
    for (const [k, word] of [['slab', 'slab'], ['walls', 'wall']] as const) {
      if (spec[k].enabled && !o[k].enabled) row(k, NOT_READ);
      else if (!spec[k].enabled && o[k].enabled) note(`A ${size(o[k].t)} mm ${word} is only in ${label}.`);
      else if (spec[k].enabled && !near(spec[k].t, o[k].t, PART_TOL)) row(k, size(o[k].t));
    }

    // ---- column grid / pillars ----
    if (kind !== 'rooms') {
      for (const [k, word] of [['xSpans', 'along the length'], ['ySpans', 'along the width']] as const) {
        const [a, b] = [spec[k], o[k]];
        if (a.length === b.length && a.every((v, i) => near(v, b[i], ROOM_TOL))) continue;
        const list = (v: number[]) => (v.length ? `${v.length} (${v.map(metres).join(', ')} m)` : 'none');
        note(`Spacings ${word}: ${list(a)} here, ${list(b)} in ${label}.`);
      }
      continue;
    }

    // ---- rooms, floor by floor ----
    const [mine, theirs] = [floorsOf(spec), floorsOf(o)];
    if (mine.length !== theirs.length) note(`${mine.length} floor${mine.length > 1 ? 's' : ''} here, ${theirs.length} in ${label}.`);
    mine.slice(0, theirs.length).forEach((fl, f) => {
      const q = theirs[f];
      const at = mine.length > 1 ? `${fl.name}: ` : '';
      if (fl.height && q.height && !near(fl.height, q.height, PART_TOL)) note(`${at}floor height ${size(fl.height)} here, ${size(q.height)} in ${label}.`);
      const match = matchRooms(fl.rooms, q.rooms);
      let sizesDiffer = false;
      fl.rooms.forEach((r, i) => {
        const m = q.rooms[match[i]];
        if (m && near(r.w, m.w, ROOM_TOL) && near(r.d, m.d, ROOM_TOL)) return;
        sizesDiffer = true;
        row(`room:${f}:${i}`, m ? roomSize(m) : NOT_READ);
      });
      q.rooms.forEach((r, i) => {
        if (match.includes(i)) return;
        sizesDiffer = true;
        note(`${at}${r.name} (${roomSize(r)} m) is only in ${label}.`);
      });
      // one wrong size moves every room after it, so places are compared only when all sizes agree
      if (!sizesDiffer)
        fl.rooms.forEach((r, i) => {
          const m = q.rooms[match[i]];
          if (!near(r.x, m.x, ROOM_TOL * 3) || !near(r.y, m.y, ROOM_TOL * 3)) row(`room:${f}:${i}`, 'same size, in another place');
        });

      // ---- doors and windows: the same two spaces, then the same size ----
      const mineKey = new Map(fl.rooms.map((r, i) => [nameKey(r.name), String(i)]));
      const theirKey = new Map<string, string>();
      match.forEach((m, i) => m >= 0 && theirKey.set(nameKey(q.rooms[m].name), String(i)));
      const pair = (op: RoomOpening, names: Map<string, string>) =>
        op.between?.[0]
          ? op.between
              .map((n) => names.get(nameKey(n || 'outside')) ?? (nameKey(n || 'outside')))
              .sort()
              .join('|')
          : null;
      const left = q.openings.map((op) => ({ op, key: pair(op, theirKey) }));
      const open = fl.openings.map((op) => ({ op, key: pair(op, mineKey) }));
      const takeOut = (test: (a: (typeof open)[0], b: (typeof left)[0]) => boolean, found?: (a: RoomOpening, b: RoomOpening) => void) => {
        for (const a of [...open]) {
          // the nearest one: a room may have two equal windows
          const i = left.reduce((best, b, k) => (a.op.type === b.op.type && test(a, b) && (best < 0 || apart(a.op, b.op) < apart(a.op, left[best].op)) ? k : best), -1);
          if (i < 0) continue;
          found?.(a.op, left[i].op);
          left.splice(i, 1);
          open.splice(open.indexOf(a), 1);
        }
      };
      takeOut(
        (a, b) => a.key !== null && a.key === b.key && sameSize(a.op, b.op),
        // places are compared only when the rooms agree: one wrong room moves everything after it
        (a, b) => !sizesDiffer && apart(a, b) > PLACE_TOL && note(`${at}${openingName(a)} is ${(apart(a, b) / 1000).toFixed(1)} m away from its place in ${label}.`),
      );
      takeOut((a, b) => (a.key === null || b.key === null) && sameSize(a.op, b.op));
      takeOut(
        (a, b) => a.key !== null && a.key === b.key,
        (a, b) => note(`${at}${openingName(a)}: ${openingSize(a)} here, ${openingSize(b)} in ${label}.`),
      );
      open.forEach(({ op }) => note(`${at}${openingName(op)} (${openingSize(op)}) is not in ${label}.`));
      left.forEach(({ op }) => note(`${at}${openingName(op)} (${openingSize(op)}) is only in ${label}.`));
    });

    // ---- roof ----
    const hasStair = (s: BuilderSpec) => floorsOf(s).at(-1)!.rooms.some((r) => /stair/i.test(r.name));
    const heightOf = (v: { enabled: boolean; h: number } | undefined, on: boolean) => (on && v?.enabled ? v.h : 0);
    for (const [word, a, b] of [
      ['Parapet', heightOf(spec.parapet, true), heightOf(o.parapet, true)],
      ['Stair cabin (mumty)', heightOf(spec.mumty, hasStair(spec)), heightOf(o.mumty, hasStair(o))],
    ] as const)
      if (!near(a, b, PART_TOL)) note(`${word} height: ${a ? size(a) : 'none'} here, ${b ? size(b) : 'none'} in ${label}.`);
  }
  return { rows, notes, count: Object.keys(rows).length + notes.length };
}
