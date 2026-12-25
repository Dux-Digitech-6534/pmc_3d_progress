import { describe, expect, it } from 'vitest';
import { compareSpecs } from '../src/domain/compareSpecs';
import { defaultSpec, type BuilderSpec } from '../src/domain/modelBuilder';

const door = { type: 'door' as const, x: 0, y: 0, width: 900, height: 2100, sill: 0 };
const house = (over: Partial<BuilderSpec> = {}): BuilderSpec => ({
  ...defaultSpec(),
  kind: 'rooms',
  rooms: [
    { name: 'Porch (open)', kind: 'open', x: 0, y: 0, w: 3000, d: 3600 },
    { name: 'Living', x: 3000, y: 0, w: 4500, d: 3600 },
    { name: 'Kitchen', x: 0, y: 3600, w: 7500, d: 3600 },
  ],
  roomOpenings: [{ ...door, between: ['Living', 'Porch (open)'] }, { ...door, between: ['Kitchen', 'outside'] }],
  upperFloors: [],
  ...over,
});
const cmp = (a: BuilderSpec, b: BuilderSpec) => compareSpecs(a, [{ label: 'B', spec: b }]);

describe('compareSpecs', () => {
  it('finds nothing when only names, corner, section direction and rounding differ', () => {
    const a = house();
    const c = a.columnTypes[0];
    const b = house({
      rooms: a.rooms!.map((r) => ({ ...r, name: r.name === 'Porch (open)' ? 'PORCH' : r.name === 'Living' ? 'Drawing room' : r.name, x: r.x + 100, y: r.y - 50, w: r.w + 10 })),
      roomOpenings: [{ ...door, between: ['outside', 'Kitchen'] }, { ...door, between: ['Porch', 'Drawing room'] }],
      columnTypes: a.columnTypes.map((t, i) => (i ? t : { ...c, w: c.d, d: c.w })),
      foundationDepth: a.foundationDepth + 4,
    });
    expect(cmp(a, b)).toEqual({ rows: {}, notes: [], count: 0 });
  });

  it('marks the wall between porch and living read 1.5 m off, on both results', () => {
    const wrong = house({ rooms: house().rooms!.map((r) => (r.name === 'Kitchen' ? r : r.name === 'Living' ? { ...r, x: 4500, w: 3000 } : { ...r, w: 4500 })) });
    expect(cmp(wrong, house()).rows).toEqual({ 'room:0:0': [{ label: 'B', value: '3.00 × 3.60' }], 'room:0:1': [{ label: 'B', value: '4.50 × 3.60' }] });
    expect(cmp(house(), wrong)).toMatchObject({ count: 2, notes: [] });
  });

  it('marks parts, and lists rooms, floors, doors and windows that only one AI has', () => {
    const a = house();
    const b = house({
      foundationDepth: a.foundationDepth + 300,
      slab: { ...a.slab, t: a.slab.t + 25 },
      plinthBeam: { ...a.plinthBeam, enabled: false },
      footingTypes: a.footingTypes.map((f) => ({ ...f, t: f.t + 50 })),
      rooms: [...a.rooms!, { name: 'Store', x: 7500, y: 0, w: 2000, d: 2000 }],
      roomOpenings: [{ ...door, width: 1000, between: ['Living', 'Porch'] }, { ...door, type: 'window', width: 1200, height: 1200, sill: 900, between: ['Kitchen', 'outside'] }],
      upperFloors: [{ name: 'First floor', height: 3000, rooms: a.rooms!, roomOpenings: [] }],
    });
    const { rows, notes } = cmp(a, b);
    expect(Object.keys(rows)).toEqual(expect.arrayContaining(['foundationDepth', 'slab', 'plinthBeam', 'footing:0']));
    expect(rows.plinthBeam[0].value).toBe('not read');
    expect(notes).toEqual([
      '1 floor here, 2 in B.',
      'Store (2.00 × 2.00 m) is only in B.',
      'door Living – Porch (open): 900 × 2100 here, 1000 × 2100 in B.',
      'door Kitchen – outside (900 × 2100) is not in B.',
      'window Kitchen – outside (1200 × 1200, sill 900) is only in B.',
    ]);
  });

  it('lists a door that is in the right wall but at another place, not one that is a little off', () => {
    const at = (x: number, y: number) => house({ roomOpenings: [{ ...door, x: 1500, y: 3600, between: ['Kitchen', 'Porch'] }, { ...door, x, y, between: ['Living', 'Porch'] }] });
    expect(cmp(at(3000, 1800), at(3000, 2100)).count).toBe(0);
    expect(cmp(at(3000, 1800), at(3000, 2800)).notes).toEqual(['door Living – Porch is 1.0 m away from its place in B.']);
  });

  it('pairs two equal windows of a room by their place', () => {
    const win = { type: 'window' as const, width: 1200, height: 1200, sill: 900, between: ['Living', 'outside'] as [string, string] };
    const [a, b] = [{ ...win, x: 7500, y: 1800 }, { ...win, x: 5000, y: 0 }];
    expect(cmp(house({ roomOpenings: [a, b] }), house({ roomOpenings: [b, a] })).count).toBe(0);
  });

  it('marks rooms of the same size that changed places, and says when the kinds differ', () => {
    const two = (x1: number, x2: number) => house({ rooms: [{ name: 'Bed', x: x1, y: 0, w: 3000, d: 3000 }, { name: 'Study', x: x2, y: 0, w: 3000, d: 3000 }], roomOpenings: [] });
    expect(cmp(two(0, 3000), two(3000, 0)).rows['room:0:0'][0].value).toBe('same size, in another place');
    expect(cmp(house(), { ...house(), kind: 'boundary' }).notes[0]).toMatch(/compound wall/);
  });
});
