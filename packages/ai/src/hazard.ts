// Ground that has been hazardous to it (v3.md): where it died, was set upon by one it was not
// fighting or its walk failed, within the hour and a screen of the spot.
const HOUR = 3_600_000;

export class Hazards {
  private setUpon: { at: number; x: number; y: number }[] = [];

  mark(at: number, where: { x: number; y: number }) {
    this.setUpon = [...this.setUpon.filter((s) => at - s.at < HOUR), { at, x: where.x, y: where.y }];
  }

  // Between 0 and 1: each more hazard there brings it nearer 1.
  of(spot: { x: number; y: number }, deaths: readonly { x?: number; y?: number }[]) {
    const near = (p: { x?: number; y?: number }) =>
      p.x !== undefined && p.y !== undefined && Math.max(Math.abs(p.x - spot.x), Math.abs(p.y - spot.y)) <= 18;
    const now = Date.now();
    const n = deaths.filter(near).length + this.setUpon.filter((s) => now - s.at < HOUR && near(s)).length;
    return n / (n + 1);
  }
}
