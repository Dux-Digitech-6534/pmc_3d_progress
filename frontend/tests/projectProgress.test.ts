import { describe, expect, it } from 'vitest';
import { projectProgress } from '../src/domain/progress';

const s = (code: string, percent: number | null) => ({ activity: { code, name: code, unit: 'm3' as const }, percent });

describe('project progress % by quantity', () => {
  it('gives every work an equal share', () => {
    const p = projectProgress([s('REINF', 60), s('SHUT', 50), s('CONC', 20), s('BRICK', 0), s('PLAST', 0)]);
    expect(p.percent).toBe(26); // (60+50+20+0+0) / 5
    expect(p.parts.map((x) => x.share)).toEqual([20, 20, 20, 20, 20]);
  });

  it('Security Cabin of 30-11: 10.5 / 5 / 15.4 / 0 / 0 / 0 over 6 works = 5.2 %', () => {
    const p = projectProgress([s('REINF', 10.47), s('SHUT', 4.98), s('CONC', 15.37), s('BRICK', 0), s('PLAST', 0), s('FIX', 0)]);
    expect(p.percent).toBe(5.1); // 30.82 / 6 = 5.14
    expect(p.parts[0].share).toBe(16.7);
  });

  it('a weight still makes a work count more', () => {
    expect(projectProgress([s('CONC', 20), s('REINF', 60)], { CONC: 3, REINF: 1 }).percent).toBe(30); // (60+20) / 4
  });

  it('is empty when nothing is planned', () => {
    expect(projectProgress([s('CONC', null)]).percent).toBeNull();
    expect(projectProgress([s('CONC', 100), s('REINF', 100)]).percent).toBe(100);
  });
});
