import { craftSystemOf, isA, npcTypes, sells } from '@gemwright/common/game/rules';
import { Layer } from '@gemwright/network/layers';

import { areaWork, bestNear } from './area-work';
import {
  bankBatch,
  bankSteps,
  depositing,
  mayHunt,
  overload,
  storedEquipment,
  storedRobes,
  storedSpellbook,
  tooling
} from './banking';
import type { Outcome } from './beliefs';
import { sales } from './commerce';
import { equipmentToKeep, weaponSkill } from './inventory';
import { foreseeHarvest, foreseeSmelt, harvestBy, mayBeForge, mayBeStation } from './knowledge';
import { looting } from './looting';
import { markRune } from './magic-travel';
import type { Treatment } from './medicine';
import type { Mind } from './mind';
import { bodyOf, movement } from './motion';
import { practice } from './practice';
import { productionIncome } from './production';
import { craftSkill } from './self';
import type { Terrain, WorkTile } from './terrain';
import { learnScrolls } from './training-spells';
import { bankRoom, guards, insurance, mountCare, recovering, recovery, safety, scavenging } from './upkeep';

// What its hands do, one client verb at a time (hands.ts).
export type Step =
  | { verb: 'pickup'; serial: number; amount: number }
  | { verb: 'recover-corpse'; serial?: number }
  | { verb: 'help' }
  | { verb: 'guards'; serial: number }
  | { verb: 'claim' }
  | { verb: 'clear-bank'; serial: number }
  | { verb: 'practice'; skill: string; serial?: number; ground?: boolean; delay: number; spell?: number }
  // `trying`: walked whatever its memory says of the way (a ghost, whom nothing can harm, always tries).
  | {
      verb: 'walk';
      x: number;
      y: number;
      range: number;
      running?: boolean;
      flying?: boolean;
      trying?: boolean;
      // Places that serve as well as this one (any bank): taken instead when one is nearer on the way.
      any?: readonly { x: number; y: number }[];
    }
  | { verb: 'seek'; kind: string; x: number; y: number; z?: number; range: number }
  | { verb: 'use'; serial: number; gump?: number }
  | { verb: 'equip'; serial: number; layer: number }
  | { verb: 'loot'; serial: number }
  | { verb: 'stow'; serial: number }
  | { verb: 'inspect'; serial: number }
  | { verb: 'drop'; serial: number; amount?: number }
  | { verb: 'dismount' }
  | { verb: 'war'; enabled: boolean }
  | { verb: 'target'; serial?: number; x?: number; y?: number; z?: number; graphic?: number }
  | { verb: 'fight'; serial: number; back?: boolean }
  | { verb: 'say'; text: string }
  | { verb: 'balance' }
  | { verb: 'deposit'; items: number[]; amounts?: Record<number, number> }
  | { verb: 'withdraw'; items: number[]; amounts?: Record<number, number> }
  | {
      verb: 'buy';
      graphic: number;
      // The type it means to buy: among offers that look alike, the one whose hover names it.
      item?: string;
      price: number;
      amount?: number;
      training?: boolean;
      types?: string[];
      // Where the vendor it walked to stands.
      at?: { x: number; y: number };
    }
  | { verb: 'learn-spell'; spell: number; scroll: number; probe: boolean }
  | { verb: 'craft'; skill: string; system: string; group: number; label: number; spell?: number }
  | { verb: 'sell'; vendor: number; items: number[] }
  | { verb: 'sell-to'; x: number; y: number; range?: number; types: string[]; names: string[]; except?: number[] }
  | { verb: 'gump-response'; gump: number; button: number }
  | { verb: 'rest'; seconds: number }
  | { verb: 'escape'; to?: { x: number; y: number } }
  | { verb: 'tame'; serial: number }
  | { verb: 'release'; serial: number }
  | { verb: 'treat'; treatment: Treatment };

export interface Option {
  key: string;
  id?: string;
  frees?: number;
  loads?: number;
  income?: { gold: number; seconds: number };
  // Seconds each try adds in carrying what it brings away to be worked (ore to a forge).
  haul?: number;
  // What one try that comes through brings at once, by weight (a whole pile of ore): it has to fit.
  brings?: number;
  consumes?: number[];
  requiresGold?: number;
  depletion?: { x: number; y: number; width: number; height: number; respawn: number };
  learn?: string;
  steps: Step[];
  foresight?: Partial<Outcome>;
  // Worth weighed here rather than foreseen (a deposit), and how long it takes.
  value?: number;
  seconds?: number;
  urgent?: boolean;
  // The seconds of the way to somewhere it seeks, measured along that way (walk-graph.ts).
  walk?: number;
  // For a trip to a spawn: the odds its kind is there when it arrives (ventures.ts).
  found?: number;
  // Getting the tool of its trade back: taking one from its bank, or buying one (banking.ts).
  tool?: boolean;
  // For a trip to a spawn: how many of its kind the spawner keeps there, each fought in turn once
  // there (a hunt is never one kill).
  kills?: number;
}
type Spot = { x: number; y: number; z: number };

// ServUO harvest and smelting both want two tiles of reach.
const reach = 2;
const away = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// What it could do here and now with what it has and what it sees, each as the attempt it would be
// (the key the mind learns it by), the client verbs that make it, and what the wiki foresees of it:
// fighting a creature in view, working a tile with a tool it carries, smelting ore at a forge,
// selling what it carries to a vendor who buys it. Spots it found spent are left alone.
const sum = (all: Record<string, number>[]) =>
  all.reduce<Record<string, number>>((t, one) => {
    for (const [k, v] of Object.entries(one)) t[k] = (t[k] ?? 0) + v;
    return t;
  }, {});

export function options(
  mind: Mind,
  terrain: Terrain | undefined,
  spent: ReadonlySet<string>,
  bankers: readonly { x: number; y: number }[] = [],
  vendors: readonly { x: number; y: number; range?: number; types: string[] }[] = [],
  forgesKnown: readonly (Spot & { id: number })[] = []
) {
  const here = mind.position;
  const found: Option[] = [];
  if (!here) return found;
  const guard = guards(mind);
  if (guard) return [guard];
  const response = mind.encounter?.response();
  if (response) return [response];
  const care = recovery(mind) ?? safety(mind, bankers);
  if (care) return [care];
  const overburdened = overload(mind, bankers);
  if (overburdened) found.push(...overburdened);
  const training = practice(mind, { bankers, vendors });
  const reserved = new Set(training.flatMap((o) => o.consumes ?? []));
  found.push(
    ...scavenging(mind, terrain),
    ...looting(mind),
    ...mountCare(mind, vendors),
    ...releasing(mind),
    ...insurance(mind, bankers),
    ...bankRoom(mind, bankers, terrain),
    ...training
  );
  const moving = movement(bodyOf(mind), mind.locomotion.experience, mind.temper.curiosity);
  const tools = tooling(mind, vendors, bankers);
  const hunts = mayHunt(mind, tools);
  for (const entity of mind.sights()) {
    const serial = entity.serial;
    const name = mind.call(serial);
    if (entity.kind !== 'mobile' || !name || !entity.position || away(here, entity.position) > 18) continue;
    // Only one it has read the name of, unless it struck first: a cat and a hell cat look alike. And
    // only one it would take on, judging what is about it as its hands will when they come to it,
    // unless it is already fighting it: one that struck it is fought back, as a player hits back.
    const foe = mind.struck(serial);
    // And only one it can see: one behind a wall it does not set out to fight.
    const seen = terrain?.sight?.(here, entity.position) !== false;
    if (
      mind.creature(name) &&
      mind.mayAttack(serial) &&
      (entity.label ? mind.attackable(serial) : foe) &&
      // One that struck it, anyone fights back; setting on one is a fighter's work, or the way back
      // to its own work for one who cannot pay for its tool.
      (foe || (hunts && seen && mind.encounter?.allows(serial) !== false))
    )
      found.push({
        key: `attack ${name}`,
        id: `attack ${serial}`,
        steps: [...arming(mind, terrain), { verb: 'fight', serial, ...(foe ? { back: true } : {}) }]
      });
  }
  const forges = [
    ...forgesKnown.map((f) => ({ ...f, serial: undefined })),
    ...[...(terrain?.findTiles({ land: [], statics: [...terrain.named('forge')] }) ?? [])].map((f) => ({
      ...f,
      id: f.id ?? 0,
      serial: undefined
    })),
    ...[...mind.sights()]
      .filter(
        (e) => e.kind === 'item' && !!terrain && mayBeForge(mind.call(e.serial), terrain.named('forge')) && e.position
      )
      .map((e) => ({ ...(e.position as Spot), id: e.graphic ?? 0, serial: e.serial }))
  ]
    .filter((forge) => mind.allowed(forge))
    .sort((a, b) => away(here, a) - away(here, b));
  // What it carries: its own things in view, not those in its bank box (out of reach once it closes).
  const mine = [...mind.belongings()].filter(([serial]) => mind.sight(serial) !== undefined && !mind.banked(serial));
  // Not what showed no target when used; nor what only got kindling while a proper tool is at hand.
  const usable = (name: string) => !mind.untargeted(name);
  const proper = (name: string, skill: string) =>
    mine.some(
      ([, other]) =>
        other.name !== name &&
        usable(other.name) &&
        !mind.care.kindlingOnly.has(other.name) &&
        harvestBy(other.name)?.skill === skill
    );
  for (const [tool, { name }] of mine) {
    const harvest = harvestBy(name);
    if (!harvest || !terrain || !usable(name) || !mind.gathers(harvest.skill)) continue;
    if (mind.care.kindlingOnly.has(name) && proper(name, harvest.skill)) continue;
    // Equivalent affordances compete by value and travel cost across the whole map.
    // Asked for every tile looked at: by its graphic, each kind's appraisal and load worked out once.
    const appraisals = new Map<number, ReturnType<Mind['appraise']>>();
    const appraisal = (spot: Pick<WorkTile, 'id' | 'land'>) => {
      const graphic = spot.id === undefined ? (spot.land ?? 0) : spot.id + 65536;
      if (!appraisals.has(graphic)) {
        const target = spot.id === undefined ? `land${spot.land}` : `tile${spot.id}`;
        const expected = foreseeHarvest(
          name,
          spot.id === undefined ? { land: spot.land } : { tile: spot.id },
          (skill) => mind.skill(skill),
          mind.skillTotal
        );
        appraisals.set(
          graphic,
          mind.appraise(`double-click my ${name} > target ${target}`, { ...expected, seconds: 1.6 })
        );
      }
      return appraisals.get(graphic);
    };
    const dug = new Map<number, number>();
    const stonesDug = (spot: Pick<WorkTile, 'id' | 'land'>) => {
      const graphic = spot.id === undefined ? (spot.land ?? 0) : spot.id + 65536;
      let stones = dug.get(graphic);
      if (stones === undefined) {
        const gained = appraisal(spot)?.outcome.gained ?? {};
        stones = Object.entries(gained).reduce((sum, [ore, n]) => sum + (mind.unitWeight(ore) ?? 0) * n, 0);
        dug.set(graphic, stones);
      }
      return stones;
    };
    // Ore is carried to a forge once a load of it is dug: each dig bears its share of that walk there and
    // back, so a rock with a forge beside it (a mine) is worth more than a lone one far from any.
    const room = mind.self.weight?.max;
    const haul = (spot: WorkTile) => {
      if (harvest.skill !== 'Mining' || !room || !forges.length) return 0;
      let forge = Number.POSITIVE_INFINITY;
      for (const f of forges) forge = Math.min(forge, away(spot, f));
      const stones = stonesDug(spot);
      return stones > 0 ? (moving(2 * forge).seconds * stones) / room : 0;
    };
    const rated = (spot: Pick<WorkTile, 'id' | 'land'>, distance: number, chance: number, carry = 0) => {
      const expected = appraisal(spot);
      if (!expected) return Number.NEGATIVE_INFINITY;
      const travel = moving(Math.max(0, distance - reach)).seconds;
      return (
        ((expected.value + expected.seconds) * chance - expected.seconds - carry - travel) /
        Math.max(1, expected.seconds + carry + travel)
      );
    };
    const score = (spot: WorkTile) =>
      spent.has(`${spot.x},${spot.y}`) || !mind.allowed(spot) || !mind.reachable(spot)
        ? Number.NEGATIVE_INFINITY
        : rated(
            spot,
            away(here, spot),
            // As likely to pay as it is to be worked in peace: where it died or was set upon lately pays less.
            mind.chance(`harvest ${tool} ${spot.x},${spot.y},${spot.z}`) *
              mind.availability(spot.x, spot.y) *
              (1 - mind.hazard(spot)),
            haul(spot)
          );
    // Kept to some cities, the ground is looked for among the tiles listed inside them at start,
    // what is on screen first (area-work.ts). Otherwise across the map's own index, the nearest
    // ground worth working first: each ring outward is only looked at while the ground inside it
    // offers nothing worth the dig (spent, exhausted, or worked out), and within a ring the yield
    // still decides.
    const area = mind.bounds ? areaWork(harvest.tiles) : undefined;
    let spots: WorkTile[] = [];
    if (area) spots = bestNear(area, here, score, (kind, distance) => Math.max(-1, rated(kind, distance, 1)));
    else
      for (const radius of [40, 80, 160, 320, Number.POSITIVE_INFINITY]) {
        const within = (spot: WorkTile) => away(here, spot) <= radius;
        const scored = (spot: WorkTile) => (within(spot) ? score(spot) : Number.NEGATIVE_INFINITY);
        const upper = (kind: Pick<WorkTile, 'id' | 'land'>, distance: number) =>
          distance > radius ? Number.NEGATIVE_INFINITY : Math.max(-1, rated(kind, distance, 1));
        spots = terrain.bestTiles(harvest.tiles, here, scored, upper);
        if (spots.some((spot) => score(spot) >= 0)) break;
      }
    for (const spot of spots) {
      const target = spot.id === undefined ? `land${spot.land}` : `tile${spot.id}`;
      const foreseen = foreseeHarvest(
        name,
        spot.id === undefined ? { land: spot.land } : { tile: spot.id },
        (skill) => mind.skill(skill),
        mind.skillTotal
      );
      found.push({
        key: `double-click my ${name} > target ${target}`,
        id: `harvest ${tool} ${spot.x},${spot.y},${spot.z}`,
        depletion: { x: spot.x, y: spot.y, ...harvest.bank },
        haul: haul(spot),
        brings:
          harvest.amount * Math.max(0, ...Object.keys(foreseen?.gained ?? {}).map((t) => mind.unitWeight(t) ?? 0)),
        steps: [
          { verb: 'walk', x: spot.x, y: spot.y, range: reach },
          // The shard's own conditions: no mining while riding, no chopping with an axe not in hand.
          ...(harvest.skill === 'Mining' ? [{ verb: 'dismount' } as const] : []),
          ...(harvest.skill === 'Lumberjacking' && mind.sight(tool)?.parent !== mind.serial
            ? [
                {
                  verb: 'equip',
                  serial: tool,
                  layer: terrain.tile(mind.graphicOf(tool) ?? 0, true).layer
                } as const
              ]
            : []),
          { verb: 'use', serial: tool },
          { verb: 'target', x: spot.x, y: spot.y, z: spot.z, graphic: spot.id ?? 0 }
        ],
        foresight: { ...foreseen, seconds: 1.6 }
      });
    }
  }
  // Ore it carries is smelted a type at a time, every pile of that type at one go, so the whole
  // load is weighed as one job; ore in its bank one pile at a time, as the pack takes it.
  const piles = new Map<string, number[]>();
  for (const [serial, { name }] of mind.belongings()) {
    if (mind.banked(serial)) piles.set(`${serial}`, [serial]);
    else if (mind.sight(serial) !== undefined) piles.set(name, [...(piles.get(name) ?? []), serial]);
  }
  // What each pile of ore would bring wherever it is smelted, worked out once for every forge.
  const smelts = [...piles.values()].flatMap((ores) => {
    const ore = ores[0] as number;
    const name = mind.belongings().get(ore)?.name ?? '';
    const type = name.split('/').find((t) => t.endsWith('Ore') && t !== 'BaseOre');
    if (!type) return [];
    const owned = ores.reduce((sum, id) => sum + (mind.belongings().get(id)?.amount ?? 0), 0);
    const stored = mind.banked(ore);
    const batch = stored ? bankBatch(mind, [{ serial: ore, amount: owned }], true) : undefined;
    const withdrawal = batch && bankSteps(mind, bankers, batch.batch);
    if (stored && !withdrawal) return [];
    const each = ores.map((id) =>
      foreseeSmelt(
        type,
        batch?.batch[0]?.amount ?? mind.belongings().get(id)?.amount ?? 0,
        mind.graphicOf(id) ?? 0,
        mind.skill('Mining'),
        mind.skillTotal
      )
    );
    const smelt = {
      ...each[0],
      gained: sum(each.map((e) => e.gained)),
      lost: sum(each.map((e) => e.lost))
    };
    if (!Object.values(smelt.gained).some((amount) => amount > 0)) return [];
    const ingots = Object.entries(smelt.gained).reduce((t, [n, k]) => t + k * (mind.unitWeight(n) ?? 0.1), 0);
    return [{ ores, name, type, owned, stored, batch, withdrawal, smelt, ingots }];
  });
  for (const forge of forges) {
    for (const { ores, name, type, owned, stored, batch, withdrawal, smelt, ingots } of smelts) {
      if (!forge) continue;
      found.push({
        key: `double-click my ${name} > target ${forge.serial === undefined ? `tile${forge.id}` : mind.call(forge.serial)}`,
        id: `smelt ${ores.join(',')} ${forge.x},${forge.y}`,
        consumes: ores,
        loads: batch?.weight,
        frees: stored
          ? -ingots
          : Math.max(
              0,
              ores.reduce((t, id) => t + (mind.described(id)?.weight ?? 0), 0) *
                Math.min(1, (smelt.lost[type] ?? 0) / Math.max(1, owned)) -
                ingots
            ),
        steps: [
          ...(withdrawal ?? []),
          { verb: 'walk', x: forge.x, y: forge.y, range: reach },
          ...ores.flatMap((id): Step[] => [
            { verb: 'use', serial: id },
            forge.serial === undefined
              ? { verb: 'target', x: forge.x, y: forge.y, z: forge.z, graphic: forge.id }
              : { verb: 'target', serial: forge.serial }
          ])
        ],
        foresight: { ...smelt, seconds: ores.length }
      });
    }
  }
  found.push(...taming(mind));
  // Short of gold for something it wants: then what it keeps in its bank may be sold to pay for it.
  const short = [...found, ...tools].some((o) => (o.requiresGold ?? 0) > mind.funds());
  found.push(...sales(mind, vendors, bankers, terrain, reserved, short));
  found.push(...storedEquipment(mind, bankers, terrain));
  found.push(...storedSpellbook(mind, bankers));
  found.push(...learnScrolls(mind));
  found.push(...storedRobes(mind, bankers));
  found.push(...tools);
  found.push(...interactions(mind, bankers, reserved));
  const work = productionIncome(mind, found, vendors);
  const next = work
    .filter((o) => (o.requiresGold ?? 0) <= mind.funds())
    .map((o) => ({
      option: o,
      prediction: mind.appraise(o.learn ?? o.key, o.foresight)
    }))
    .sort(
      (a, b) =>
        (b.option.value ?? b.prediction?.value ?? -Infinity) /
          Math.max(1, b.prediction?.seconds ?? b.option.seconds ?? 1) -
        (a.option.value ?? a.prediction?.value ?? -Infinity) /
          Math.max(1, a.prediction?.seconds ?? a.option.seconds ?? 1)
    )[0];
  // What a practice it might take up could use is not held back from the bank: only the plan it is
  // at holds its things (planning.ts).
  // Ore it can smelt at a forge it reaches is smelted, not stored: only ingots go to the bank.
  const smeltable = new Set(
    found.filter((o) => o.id?.startsWith('smelt ')).flatMap((o) => o.consumes?.filter((id) => !mind.banked(id)) ?? [])
  );
  if (!overburdened) work.push(...depositing(mind, bankers, terrain, next?.prediction?.outcome?.died ?? 0, smeltable));
  // At a town's bank, a rune marked to come back to by Recall (magic-travel.ts).
  const marking = markRune(mind, bankers);
  if (marking) work.push(marking);
  // Raised again and still weak: anything useful but a new fight (fighting back stays), or a rest.
  if (recovering(mind)) {
    const rest: Option = {
      key: 'rest after resurrection',
      value: 0,
      seconds: 3,
      steps: [{ verb: 'rest', seconds: 3 }]
    };
    return [...work.filter((o) => !o.steps.some((s) => s.verb === 'seek' || (s.verb === 'fight' && !s.back))), rest];
  }
  return work;
}

// What what it carries and who stands near offer beyond the trades it already knows: a thing whose
// use answers with a menu, or a person, is tried once on its own, and what it answers with becomes
// the affordances to choose among — every button of every menu reachable from the one its use opens,
// each answered along the chain of buttons that leads there, or a station to work where a tool's use
// asks for a target. Whatever the trade (blacksmithing, tailoring, carpentry, tinkering...) and
// whoever the person, the same rules and answers carry it, with no branch per profession or per
// relation. What each interaction costs and brings is learned by trying it (mind.ts); one it has
// priced is not offered while it cannot pay.
function interactions(
  mind: Mind,
  bankers: readonly { x: number; y: number }[],
  reserved: ReadonlySet<number> = new Set()
) {
  const here = mind.position;
  const found: Option[] = [];
  if (!here) return found;
  const stations = [...mind.sights()]
    .filter((entity) => entity.kind === 'item' && entity.position && mayBeStation(mind.call(entity.serial)))
    .sort((a, b) => away(here, a.position as Spot) - away(here, b.position as Spot));
  const inputs = (key: string, also: { serial: number; amount: number }[] = []) => {
    const expected = mind.appraise(key)?.outcome;
    const requested: { serial: number; amount: number }[] = [...also];
    const consumes: number[] = [];
    for (const [name, amount] of Object.entries(expected?.lost ?? {})) {
      let remaining = Math.ceil(amount);
      for (const [serial, item] of mind.belongings()) {
        if (
          !remaining ||
          mind.banked(serial) ||
          mind.sight(serial) === undefined ||
          !item.name.split('/').some((type) => name.split('/').includes(type))
        )
          continue;
        consumes.push(serial);
        remaining -= Math.min(remaining, item.amount);
      }
      let missing = remaining;
      for (const [serial, item] of mind.belongings()) {
        if (!missing || !mind.banked(serial) || !item.name.split('/').some((type) => name.split('/').includes(type)))
          continue;
        const taking = Math.min(missing, item.amount);
        requested.push({ serial, amount: taking });
        consumes.push(serial);
        missing -= taking;
      }
      if (missing > 0) return undefined;
    }
    if (!requested.length) return { steps: [] as Step[], consumes, weight: 0 };
    const batch = bankBatch(mind, requested);
    const steps = batch && bankSteps(mind, bankers, batch.batch);
    return batch && steps ? { steps, consumes: requested.map((r) => r.serial), weight: batch.weight } : undefined;
  };
  // Every menu reachable from the one a use opens, each reached by answering the buttons that lead
  // there: the whole chain, its branches, and the ways back to where it started. `address` is what
  // the keys call it, `name` what its menus are kept under.
  const menus = (
    address: string,
    name: string,
    serial: number,
    before: Step[],
    also: { serial: number; amount: number }[] = []
  ) => {
    const rootKey = mind.root(name);
    const root = rootKey === undefined ? undefined : mind.menu(rootKey);
    if (rootKey === undefined || !root) return false;
    const reached: { key: string; via: { gump: number; button: number }[] }[] = [{ key: rootKey, via: [] }];
    for (const node of reached) {
      const menu = mind.menu(node.key);
      if (!menu) continue;
      for (const button of menu.buttons) {
        const path = node.via.map((step) => ` > gump-response ${step.gump}:${step.button}`).join('');
        const key = `double-click ${address}${path} > gump-response ${menu.gump}:${button}`;
        // A button that has brought nothing, tried and tried again, is pressed no more.
        if (mind.fruitless(key)) continue;
        const supply = inputs(key, also);
        if (!supply) continue;
        found.push({
          key,
          id: `interact ${serial} ${node.via.map((step) => `${step.gump}:${step.button}>`).join('')}${menu.gump}:${button}`,
          consumes: supply.consumes,
          loads: supply.weight,
          steps: [
            ...supply.steps,
            ...before,
            { verb: 'use', serial, gump: root.gump },
            ...node.via.map((step) => ({ verb: 'gump-response' as const, ...step })),
            { verb: 'gump-response', gump: menu.gump, button }
          ],
          ...(mind.knows(key) ? {} : { value: mind.temper.curiosity, seconds: 1 })
        });
      }
      if (node.via.length >= 3) continue;
      for (const button of menu.buttons) {
        const child = mind.through(node.key, button);
        if (child === undefined || reached.some((seen) => seen.key === child) || !mind.menu(child)) continue;
        reached.push({ key: child, via: [...node.via, { gump: menu.gump, button }] });
      }
    }
    return true;
  };
  const systemOf = (name: string) =>
    name
      .split('/')
      .map((type) => craftSystemOf(type))
      .find(Boolean);
  const carriedSystems = new Set(
    [...mind.belongings()].flatMap(([serial, item]) =>
      mind.sight(serial) !== undefined && !mind.banked(serial) ? [systemOf(item.name)] : []
    )
  );
  const bankedSystems = new Set<string>();
  for (const [serial, item] of mind.belongings()) {
    if (reserved.has(serial)) continue;
    // Only the tools of a craft it has some skill in.
    const system = systemOf(item.name);
    if (!system || !(mind.skill(craftSkill[system] ?? '') > 0)) continue;
    // A tool kept in its bank is taken out to work, one of a craft it carries none of.
    if (mind.banked(serial)) {
      if (carriedSystems.has(system) || bankedSystems.has(system)) continue;
      bankedSystems.add(system);
      menus(`my ${item.name}`, item.name, serial, [], [{ serial, amount: 1 }]);
      continue;
    }
    if (mind.sight(serial) === undefined) continue;
    if (menus(`my ${item.name}`, item.name, serial, [])) continue;
    if (mind.asksTarget(item.name)) {
      const station = stations.find((entity) => entity.position !== undefined && away(here, entity.position) <= 18);
      if (station?.position !== undefined) {
        const key = `double-click my ${item.name} > target ${mind.call(station.serial)}`;
        const supply = inputs(key);
        if (supply)
          found.push({
            key,
            id: `work ${serial} ${station.serial}`,
            consumes: supply.consumes,
            loads: supply.weight,
            steps: [...supply.steps, { verb: 'use', serial }, { verb: 'target', serial: station.serial }],
            ...(mind.knows(key) ? {} : { value: mind.temper.curiosity, seconds: 1 })
          });
      }
      continue;
    }
    if (!mind.tried(item.name))
      found.push({
        key: `double-click my ${item.name}`,
        id: `probe ${serial}`,
        steps: [{ verb: 'use', serial }],
        value: mind.temper.curiosity,
        seconds: 1
      });
  }
  // A person answers to being addressed as a tool does: tried once on its own, then weighed by what
  // its answers bring, each answer learned of that person alone under the name it calls itself. Not
  // a tool of any trade and not quarry: no station to work and no cursor, only what it answers.
  for (const entity of mind.sights()) {
    const serial = entity.serial;
    if (entity.kind !== 'mobile' || !entity.position || serial === mind.mount) continue;
    const name = mind.call(serial);
    const label = mind.label(serial);
    if (!name || !label || mind.creature(name) || away(here, entity.position) > 18) continue;
    // Quest givers and town criers serve it nothing: passed by, never addressed.
    if (mind.passesBy(serial)) continue;
    const walk: Step = { verb: 'walk', x: entity.position.x, y: entity.position.y, range: 2 };
    if (menus(label, label, serial, [walk])) continue;
    if (!mind.tried(label))
      found.push({
        key: `double-click ${label}`,
        id: `greet ${serial}`,
        steps: [walk, { verb: 'use', serial }],
        value: mind.temper.curiosity,
        seconds: 1
      });
  }
  return found;
}

// What a vendor asks for a creature (an animal trainer's horse): what taming one saves.
const prices = new Map<string, number | undefined>();
const boughtFor = (type: string) => {
  if (!prices.has(type))
    prices.set(
      type,
      npcTypes
        .flatMap((npc) => sells(npc).filter((offer) => offer.type === type))
        .reduce<number | undefined>(
          (low, offer) => (low === undefined || offer.price < low ? offer.price : low),
          undefined
        )
    );
  return prices.get(type);
};

// A pet it tamed and does not ride is let go, as a player lets one go: it only follows it about and
// takes up a follower's place. Within the 14 tiles the shard's release needs (ConfirmReleaseGump).
function releasing(mind: Mind): Option[] {
  const here = mind.position;
  if (!here) return [];
  return [...mind.care.pets].flatMap((serial) => {
    const at = mind.sight(serial)?.position;
    if (serial === mind.mount || !at || away(here, at) > 14) return [];
    return [
      {
        key: 'release pet',
        id: `release ${serial}`,
        urgent: true,
        value: 1,
        seconds: 2,
        steps: [{ verb: 'release' as const, serial }]
      }
    ];
  });
}

// With no mount of its own, a mount it can tame in view (self.ts `abilities().tames`): worth what
// a trainer asks for one at the odds of taming it, over the 9 to 12 seconds a try takes (ServUO
// AnimalTaming), then ridden.
function taming(mind: Mind): Option[] {
  const here = mind.position;
  if (!here || mind.riding || mind.mount !== undefined) return [];
  const tames = new Map(
    mind.self
      .abilities()
      .tames.filter((c) => c.mount)
      .map((c) => [c.name, c])
  );
  const found: Option[] = [];
  for (const entity of mind.sights()) {
    const serial = entity.serial;
    if (entity.kind !== 'mobile' || !entity.position || away(here, entity.position) > 18) continue;
    const kind = mind
      .call(serial)
      ?.split('/')
      .find((type) => tames.has(type));
    const can = kind === undefined ? undefined : tames.get(kind);
    const price = kind === undefined ? undefined : boughtFor(kind);
    if (!kind || !can || !price) continue;
    const seconds = 12;
    found.push({
      key: `tame ${kind}`,
      id: `tame ${serial}`,
      value: can.chance * price - seconds,
      seconds,
      steps: [
        { verb: 'walk', x: entity.position.x, y: entity.position.y, range: 2 },
        { verb: 'tame', serial },
        { verb: 'use', serial }
      ]
    });
  }
  return found;
}

export function arming(mind: Mind, terrain: Terrain | undefined): Step[] {
  const inHands = (e: { parent?: number; layer?: number }) =>
    e.parent === mind.serial && (e.layer === Layer.OneHanded || e.layer === Layer.TwoHanded);
  const held = [...mind.sights()].filter((e) => inHands(e) && weaponSkill(mind.belongings().get(e.serial)?.name ?? ''));
  const keep = [...equipmentToKeep(mind, terrain)].filter((serial) => {
    const name = mind.belongings().get(serial)?.name ?? '';
    return weaponSkill(name) || name.split('/').some((type) => isA(type, 'BaseShield'));
  });
  const weapon = keep.find((serial) => weaponSkill(mind.belongings().get(serial)?.name ?? ''));
  const skill = weapon === undefined ? undefined : weaponSkill(mind.belongings().get(weapon)?.name ?? '');
  if (skill && mind.skill(skill) < mind.skill('Wrestling'))
    return held.map((e) => ({ verb: 'stow' as const, serial: e.serial }));
  if (!terrain) return [];
  // The shield first: putting it on frees the hand a two-handed weapon held.
  const order = keep.sort((a, b) => Number(a === weapon) - Number(b === weapon));
  return order.flatMap((serial) => {
    const item = mind.sight(serial);
    if (!item || item.parent === mind.serial || item.graphic === undefined) return [];
    const layer = terrain.tile(item.graphic, true).layer;
    return layer ? [{ verb: 'equip' as const, serial, layer }] : [];
  });
}
