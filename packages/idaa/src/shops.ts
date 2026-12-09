import type { World } from './act';
import { noul } from './ai/types';
import type { ActiveIntent, SellTrip } from './intent';
import type { WorldPerception } from './perception';
import { whereabouts } from './whereabouts';

// About how many steps a minute of travel covers, running and walking mixed (as trip.ts reckons).
const STEPS_A_MINUTE = 200;

const shopFacts = (s: SellTrip, where: string) => {
  const minutes = s.steps / STEPS_A_MINUTE;
  const names = s.names?.slice(0, 6).join(', ');
  const rate = Math.round(s.gold / Math.max(minutes, 0.5));
  return [
    where,
    `buys ${s.items} of the goods${names ? ` (${names})` : ''} for about ${s.gold} gold`,
    minutes < 1 ? 'under a minute away' : `about ${Math.round(minutes)} minute(s) away`,
    `about ${rate} gold a minute of the way there`
  ];
};

/**
 * The shop for the next stop of a trip (the others can follow): the nearest few meet two at a time, each pair asked both ways
 * round, on what each buys, for how much, and how far it is. Kept on the intent for the stop.
 */
export async function chooseShop(
  r: World,
  intent: ActiveIntent,
  perception: WorldPerception
): Promise<SellTrip | null> {
  const shops = r.shopsFor(perception);
  const kept = shops.find((s) => s.vendor.key === intent.shopKey);
  if (kept) return kept;
  const pool = shops.slice(0, 3);
  let best = pool[0];
  if (!best) return null;
  const { weight, maxWeight } = perception.self;
  const label = (s: SellTrip) => `${s.vendor.name} ${s.steps} steps away`;
  for (const next of pool.slice(1)) {
    const ask = async (x: SellTrip, y: SellTrip) => {
      const answer = await r.provider.decide({
        state: {
          layer: 'judgement',
          pack: weight !== null && maxWeight !== null ? `${weight}/${maxWeight} stones` : null,
          [label(x)]: shopFacts(x, whereabouts(r.way, perception.self.position, x.vendor.position)),
          [label(y)]: shopFacts(y, whereabouts(r.way, perception.self.position, y.vendor.position))
        },
        questions: {
          first: noul(`Should the character's next stop be the ${label(x)} rather than the ${label(y)}?`, {
            true: `Yes: the ${label(x)} first; the other can still come after`,
            false: `No: the ${label(y)} first; the other can still come after`
          })
        }
      });
      return answer.answers.first.noul;
    };
    const p = ((await ask(next, best)) + 1 - (await ask(best, next))) / 2;
    r.logger.agent(`[WAY    ] Shop: ${label(next)} over ${label(best)} ${Math.round(p * 100)}%`);
    if (p > 0.5) best = next;
  }
  intent.shopKey = best.vendor.key;
  return best;
}

/**
 * Shops no way was found to, each with where the character stood then: from there it is set aside;
 * anywhere else (through a teleporter, out of the building) the way is looked for again.
 */
export class NoWay {
  private readonly from = new Map<string, { x: number; y: number }>();

  record(key: string, at: { x: number; y: number }) {
    this.from.set(key, { x: at.x, y: at.y });
  }

  blocks(key: string, here: { x: number; y: number } | null) {
    const at = this.from.get(key);
    return !!at && !!here && Math.max(Math.abs(at.x - here.x), Math.abs(at.y - here.y)) < 8;
  }

  clear() {
    this.from.clear();
  }
}
