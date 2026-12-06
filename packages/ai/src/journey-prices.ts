// Places are priced once per motivation (v3.md): the same list while it stays within a screen of
// where it priced them and nothing it is keyed by changes (what it is after, its corridor, what it
// knows of the places, what befell it), for its patience's while; a route search to every spawn
// place at every decision was the hottest part of a decision.
export class JourneyPrices<T> {
  private priced?: { list: T[]; at: { x: number; y: number }; key: readonly unknown[]; time: number };

  get(here: { x: number; y: number } | undefined, key: readonly unknown[], patience: number, price: () => T[]) {
    const priced = this.priced;
    const now = Date.now();
    if (
      priced &&
      here &&
      priced.key.every((k, i) => k === key[i]) &&
      Math.max(Math.abs(here.x - priced.at.x), Math.abs(here.y - priced.at.y)) <= 18 &&
      now - priced.time < 60_000 * (1 + patience)
    )
      return priced.list;
    const list = price();
    this.priced = here && { list, at: here, key, time: now };
    return list;
  }
}
