import type { Turn, World } from './act';
import type { ActiveIntent } from './intent';
import { GOLD_GRAPHIC } from './knowledge';
import type { Lesson } from './lessons';
import type { KnownPlace, WorldPerception } from './perception';
import { chebyshevDistance, REACH } from './perception';
import { sleepAbortable } from './resident';

// ServUO BaseCreature teaching: a vendor's menu offers "Train <skill>" (6000 + SkillName, sent as
// cliloc 3006000 + id); chosen, it names its price (1019077, the gold in its affix); gold given to it
// is taught for (501540 "Your skill level increases"), or refused (501508, 501509, 501510).
const TRAIN_ENTRY = 3006000;
const PRICE = 1019077;
const LEARNED = 501540;
const REFUSED = new Set([501508, 501509, 501510]);
// Banker: "Thou hast withdrawn gold from thy account" (1010005), or not so much gold (500384).
const WITHDRAWN = 1010005;
const NO_GOLD = 500384;
/** How many vendors a character takes lessons from in all: past a few, the rest is peanuts. */
export const MOST_TRAINERS = 3;

export interface LessonPlace {
  vendor: KnownPlace;
  steps: number | null;
  lessons: Lesson[];
}

const waitFor = async (r: World, done: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !done()) await sleepAbortable(100, r.signal, r.session.signal);
  return done();
};

/** Gold carried for the lessons, taken from the bank first when short: whether in hand, or still on its way to the bank. */
async function goldInHand(
  r: World,
  perception: WorldPerception,
  needed: number,
  activeIntent: ActiveIntent
): Promise<boolean | 'walking'> {
  const { session, logger, travelToward } = r;
  const short = needed - (perception.self.gold ?? 0);
  if (short <= 0) return true;
  const bank = perception.nearestBank;
  // A banker within earshot takes the request where it stands ("bank" is heard within 12 tiles).
  const heardBy = perception.bankers.some((b) => (b.distance ?? 99) <= 12);
  if (!bank && !heardBy) return false;
  const here = perception.self.position;
  if (!heardBy && bank && (!here || chebyshevDistance(here, { ...bank, z: here.z, direction: 0 }) > 8)) {
    const status = await travelToward(activeIntent, bank, bank.name, 8, false, true);
    if (status !== 'arrived') return status === 'blocked' ? false : 'walking';
  }
  const heard = session.world.heard;
  session.say(`withdraw ${short}`);
  const said = () => session.world.journalSince(heard).find((e) => e.cliloc === WITHDRAWN || e.cliloc === NO_GOLD);
  await waitFor(r, () => said() !== undefined);
  logger.agent(`[WAY    ] Withdrew ${short} gold for lessons: ${said()?.cliloc === WITHDRAWN ? 'done' : 'refused'}`);
  return said()?.cliloc === WITHDRAWN;
}

/** Takes each lesson a vendor gives: its menu's "Train", its price heard, the gold given. */
export async function actLearnSkills(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const { session, store, logger, characterId, shardKey, travelToward, vendorAt, findBackpackSerial } = r;
  activeIntent.remainingActions = 0;
  const place = perception.lessonPlaces?.[0];
  if (!place) return;
  const needed = place.lessons.reduce((sum, l) => sum + l.gold, 0);
  const gold = await goldInHand(r, r.currentPerception(), needed, activeIntent);
  if (gold === 'walking') activeIntent.remainingActions = 1;
  if (gold !== true) return;
  const status = await travelToward(activeIntent, place.vendor.position, place.vendor.name, REACH, false, true);
  if (status !== 'arrived') {
    activeIntent.remainingActions = status === 'blocked' ? 0 : 1;
    return;
  }
  const vendor = vendorAt(place.vendor);
  if (vendor === null || !session.world.entities.has(vendor)) {
    logger.agent(`[WAY    ] No ${place.vendor.name} here to learn from`);
    return;
  }
  let learned = 0;
  for (const lesson of place.lessons) {
    const menu = await session.context(vendor).catch((error: Error) => {
      logger.agent(`[WAY    ] No menu from ${place.vendor.name}: ${error.message}`);
      return [];
    });
    const entry = menu.find((e) => e.cliloc === TRAIN_ENTRY + lesson.id && !(e.flags & 1));
    if (!entry) {
      const offered = menu.filter((e) => e.cliloc >= TRAIN_ENTRY && e.cliloc < TRAIN_ENTRY + 100);
      logger.agent(
        `[WAY    ] ${place.vendor.name} offers no lesson in ${lesson.skill}; it offers: ${offered.map((e) => `${e.cliloc - TRAIN_ENTRY}${e.flags & 1 ? ' (not to her)' : ''}`).join(', ') || 'none'}`
      );
      continue;
    }
    const heard = session.world.heard;
    session.selectContext(vendor, entry.index);
    const quote = () => session.world.journalSince(heard).find((e) => e.cliloc === PRICE && e.serial === vendor);
    if (!(await waitFor(r, () => quote() !== undefined))) {
      logger.agent(`[WAY    ] ${place.vendor.name} named no price for ${lesson.skill}`);
      continue;
    }
    const price = Number.parseInt(quote()?.text ?? '', 10);
    const pack = findBackpackSerial();
    const gold = pack === null ? undefined : session.world.childrenOf(pack).find((e) => e.graphic === GOLD_GRAPHIC);
    if (!gold || !Number.isFinite(price) || price <= 0) continue;
    const paid = session.world.heard;
    await session.giveToMobile(gold.serial, vendor, Math.min(price, gold.amount ?? 1));
    const answer = () =>
      session.world.journalSince(paid).find((e) => e.cliloc === LEARNED || REFUSED.has(e.cliloc ?? 0));
    await waitFor(r, () => answer() !== undefined);
    const ok = answer()?.cliloc === LEARNED;
    logger.agent(
      `[WAY    ] Lesson in ${lesson.skill} from ${place.vendor.name} for ${price} gold: ${ok ? 'learned' : 'refused'}`
    );
    if (ok) learned++;
  }
  // A vendor that taught nothing is not offered again this session.
  if (learned === 0) r.untaught.add(place.vendor.key);
  if (learned > 0) {
    turn.loopBreaker.recordProgress();
    store.upsertBelief({
      characterId,
      shardKey,
      kind: 'trained_with',
      key: String(vendor),
      value: { name: place.vendor.name, at: Date.now() },
      confidence: 1,
      ttlMs: null
    });
  }
}
