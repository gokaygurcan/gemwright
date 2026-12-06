import type { HistoryEvent } from './history';

export class CareMemory {
  deaths: { at: number; x?: number; y?: number; map?: number | null }[] = [];
  stranded: number[] = [];
  mending = false;
  // Its health when it first saw itself raised, to learn how fast it comes back.
  raisedAt?: { at: number; hits: number };
  corpse?: { at: number; x: number; y: number; z: number; map: number | null };
  corpseTried?: number;
  rode = false;
  claimAfter = 0;
  helpAfter = 0;
  helpUses: number[] = [];
  knownSpells = new Set<number>();
  spending: { at: number; amount: number }[] = [];
  cooldowns = new Map<string, number>();
  // Kinds of its things that showed no target when used (a Scythe), and that only got kindling
  // from a tree ("An axe would probably get you more wood"): no tools to gather with, or poor ones.
  untargeted = new Set<string>();
  kindlingOnly = new Set<string>();
  // The creatures it tamed and has not let go: what its taming cursor was last put on, when the shard
  // answered that it took it as master (ServUO AnimalTaming 502799, 502797).
  pets = new Set<number>();
  // Corpses it has emptied, ones the shard will not let it loot (or only as a criminal), and its own
  // kills it had to leave unlooted, by where they lie (looting.ts).
  looted = new Set<number>();
  forbidden = new Set<number>();
  skipped = new Map<number, { x: number; y: number; map: number; name: string; at: number }>();
  // Runes it marked and where: the rune itself does not say (magic-travel.ts).
  runes = new Map<number, { x: number; y: number; z: number; map: number }>();
  private tamedLast?: number;

  observe(event: HistoryEvent) {
    const data = event.data as Record<string, unknown>;
    if (event.kind === 'awake' || event.kind === 'care')
      for (const [key, until] of this.cooldowns) if (until <= event.at) this.cooldowns.delete(key);
    if (event.kind === 'died') {
      this.deaths = [...this.deaths.filter((d) => event.at - d.at < 3_600_000), { at: event.at, ...event.where }];
      if (event.where) this.corpse = { at: event.at, ...event.where };
      this.mending = true;
    }
    if (['revealed', 'gained', 'changed'].includes(event.kind) && data.layer === 25) {
      this.rode = true;
      this.claimAfter = 0;
    }
    if (event.kind === 'acted' && data.verb === 'target' && typeof data.serial === 'number' && data.serial > 0)
      this.tamedLast = data.serial;
    if (event.kind === 'heard' && (data.cliloc === 502799 || data.cliloc === 502797) && this.tamedLast !== undefined)
      this.pets.add(this.tamedLast);
    if (event.kind === 'care') {
      const action = String(data.action);
      if (action === 'released') this.pets.delete(Number(data.serial));
      if (action === 'training-spent' && typeof data.amount === 'number') {
        this.spending = this.spending.filter((s) => event.at - s.at < 3_600_000);
        this.spending.push({ at: event.at, amount: data.amount });
      }
      if (action === 'spell-known') this.knownSpells.add(Number(data.spell));
      if (action === 'looted' || action === 'loot-forbidden') {
        (action === 'looted' ? this.looted : this.forbidden).add(Number(data.serial));
        this.skipped.delete(Number(data.serial));
      }
      if (action === 'corpse-skipped')
        this.skipped.set(Number(data.serial), {
          x: Number(data.x),
          y: Number(data.y),
          map: Number(data.map),
          name: String(data.name),
          at: event.at
        });
      if (action === 'rune-marked')
        this.runes.set(Number(data.serial), {
          x: Number(data.x),
          y: Number(data.y),
          z: Number(data.z),
          map: Number(data.map)
        });
      if (action === 'no-target') this.untargeted.add(String(data.name));
      if (action === 'kindling-only') this.kindlingOnly.add(String(data.name));
      if (action === 'corpse-failed') this.corpseTried = this.corpse?.at;
      if (action === 'corpse') this.corpse = undefined;
      if (action === 'claim') {
        this.claimAfter = event.at + 3_600_000;
        if (data.answer === 'none') this.rode = false;
      }
      if (action === 'help-request') this.helpAfter = event.at + 30 * 60_000;
      if (action === 'help-used') this.helpUses.push(event.at);
      if (typeof data.until === 'number') this.cooldowns.set(String(data.key), data.until);
    }
    if (event.kind === 'spell-missing') this.knownSpells.delete(Number(data.spell));
    if (event.kind === 'stranded') this.stranded.push(event.at);
    // What is too old to count is forgotten as time passes, not when asked: asking changes nothing.
    this.deaths = this.deaths.filter((d) => event.at - d.at < 3_600_000);
    this.stranded = this.stranded.filter((at) => event.at - at < 3_600_000);
    this.helpUses = this.helpUses.filter((at) => event.at - at < 24 * 3_600_000);
    if (event.kind === 'self' || event.kind === 'awake') {
      const self = event.kind === 'awake' ? data.self : data;
      const health = (self as { health?: { current: number; max: number } } | undefined)?.health;
      if (health && this.mending && !this.raisedAt) this.raisedAt = { at: event.at, hits: health.current };
      if (health && health.current >= health.max * 0.8) {
        this.mending = false;
        this.raisedAt = undefined;
      }
    }
  }

  // Hit points a second it has been seen to get back since it was raised, once enough time has passed.
  healing(now: number, hits: number) {
    const from = this.raisedAt;
    if (!from || now - from.at < 10_000 || hits <= from.hits) return undefined;
    return (hits - from.hits) / ((now - from.at) / 1000);
  }

  trainingSpent(now = Date.now()) {
    return this.spending.filter((s) => now - s.at < 3_600_000).reduce((sum, s) => sum + s.amount, 0);
  }

  needsHelp(now = Date.now()) {
    const recent = (at: number, within: number) => now - at < within;
    return (
      now >= this.helpAfter &&
      this.helpUses.filter((at) => recent(at, 24 * 3_600_000)).length < 2 &&
      (this.deaths.filter((d) => recent(d.at, 3_600_000)).length >= 3 ||
        this.stranded.filter((at) => recent(at, 3_600_000)).length >= 3)
    );
  }
}
