import { describe, expect, it } from 'vitest';
import { type StatsLike, readStats } from './stats';

function report(entries: Record<string, unknown>[]): StatsLike {
  const m = new Map(entries.map((e) => [e.id as string, e]));
  return { forEach: (cb) => m.forEach((v) => cb(v)), get: (id) => m.get(id) };
}

const local = (type: string) => ({ id: 'L', type: 'local-candidate', candidateType: type });
const remote = (type: string) => ({ id: 'R', type: 'remote-candidate', candidateType: type });
const pair = { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.0423 };

describe('つながり方の診断', () => {
  it('どちらかが中継（relay）なら「中継」。往復時間はミリ秒', () => {
    const r = report([{ id: 'T', type: 'transport', selectedCandidatePairId: 'P' }, pair, local('srflx'), remote('relay')]);
    expect(readStats(r)).toEqual({ route: 'relay', rtt: 42 });
  });

  it('両方とも中継でなければ「直接」', () => {
    const r = report([{ id: 'T', type: 'transport', selectedCandidatePairId: 'P' }, pair, local('host'), remote('srflx')]);
    expect(readStats(r)?.route).toBe('direct');
  });

  it('transport に書いていないブラウザでも、選ばれた候補のペアから分かる', () => {
    const r = report([{ ...pair, nominated: true, state: 'succeeded' }, local('relay'), remote('host')]);
    expect(readStats(r)?.route).toBe('relay');
  });

  it('まだ経路が決まっていなければ null', () => {
    expect(readStats(report([{ ...pair, state: 'in-progress' }, local('host'), remote('host')]))).toBeNull();
  });
});
