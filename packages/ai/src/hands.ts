import { GARGOYLE_BODIES } from '@gemwright/common/game/bodies';
import { isDeathRobe } from '@gemwright/common/game/items';
import { npcTypes, skillOf } from '@gemwright/common/game/rules';
import { skillId } from '@gemwright/common/game/skills';
import { CommandRejected } from '@gemwright/network/errors';
import { Layer } from '@gemwright/network/layers';
import { Opcode } from '@gemwright/network/opcodes';
import { Actions } from '@gemwright/network/replies';
import type { PlayerSession } from '@gemwright/network/session';

import { BANKER_SPEECH_RANGE, reportedBankGold } from './bank-rules';
import { bankCount, descendants, seeBank } from './bank-space';
import { CareHands } from './care-hands';
import { mayBeDoor } from './doors';
import type { Encounter } from './encounter';
import { facts, identify, isKind, passedBy, trades, WEAR_REASONS } from './knowledge';
import { takeMoongate } from './moongate';
import { bodyOnScreen, type Locomotion, motion } from './motion';
import { observedTerrain } from './observed-terrain';
import type { Step } from './options';
import { routeSeed } from './path-search';
import { screenOf } from './perceive';
import type { Reach } from './reach';
import { directionTo, type Terrain } from './terrain';
import { TrainingHands } from './training-hands';
import { nearer } from './way';

const away = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
// "You must wait to perform another action" (ServUO 500119): the shard's pace between uses.
const busy = 500119;
// How close it must stand to open or take from something (ServUO: 2 tiles).
const reach = 2;
// Farther than this a walk follows the way it knows; nearer, a route search alone.
const FAR = 48;

// Its hands: each step as the client does it, and only what the client could do then (the
// arbiter is the client's own physics). A step that the world refuses ends what it was doing:
// false, and the mind learns from what came of it. `going` says whether to keep at it.
// ServUO AnimalTaming's last word: accepted as master (or already its own), and every way it ends
// otherwise (the roll failed, refused at the cursor, or broken off).
const tamed: ReadonlySet<number> = new Set([502799, 502797]);
const untamed: ReadonlySet<number> = new Set([
  502798, // You fail to tame the creature.
  502806, // You have no chance of taming this creature.
  502805, // You seem to anger the beast!
  1049655, // That creature cannot be tamed.
  502804, // That animal looks tame already.
  1049653, // That creature can only be tamed by males.
  1049652, // That creature can only be tamed by females.
  502801, // You can't tame that!
  1049611, // You have too many followers to tame that creature.
  1005615, // This animal has had too many owners and is too upset for you to tame.
  1054025, // You must subdue this creature before you can tame it!
  1042590, // You cannot tame this creature.
  502802, // Someone else is already taming this.
  502469, // That being cannot be tamed.
  502795, // You are too far away to continue taming.
  502796, // You are dead, and cannot continue taming.
  1049654, // You do not have a clear path to the animal you are taming...
  502794 // The animal is too angry to continue taming.
]);

// A vendor's answer when nothing offered is anything it buys (ServUO BaseVendor.VendorSell).
const notInterested = 'You have nothing I would be interested in.';

const vendorTypes: ReadonlySet<string> = new Set(npcTypes);
// What the shard says to a rider it is not theirs to ride (ServUO BaseMount.OnDoubleClick).
const notYours = 501264;
const wildMount = 501263;

/** Whether one of these lines was heard since the mark (`world.heard`, which outlasts the journal dropping old lines). */
export const heardSince = (
  world: { journalSince: (mark: number) => { cliloc?: number }[] },
  mark: number,
  clilocs: readonly number[]
) => world.journalSince(mark).some((e) => e.cliloc !== undefined && clilocs.includes(e.cliloc));

export class Hands {
  // Mounts it tried that would not take it.
  private readonly notMine = new Set<number>();

  constructor(
    private readonly session: PlayerSession,
    private readonly terrain: Terrain | undefined,
    // Its own mount while it stands off it (the mind knows which one is its own).
    private readonly mount: () => number | undefined = () => undefined,
    // What it calls a thing, and what that is worth to it: what it takes from a corpse.
    private readonly call: (serial: number) => string | undefined = () => undefined,
    private readonly worth: (serial: number) => number = () => 0,
    private readonly locomotion?: Locomotion,
    private readonly canFollowThrough: () => boolean = () => true,
    private readonly encounter?: Encounter
  ) {
    if (terrain?.directory) this.terrain = observedTerrain(terrain, session);
  }

  private get world() {
    return screenOf(this.session);
  }

  async do(step: Step, going: () => boolean | Promise<boolean>): Promise<boolean> {
    if (!(await going())) {
      if (this.world.target && this.session.phase === 'ready') this.session.target(null);
      return false;
    }
    const care = new CareHands(this.session, (kind, data) => this.notice?.(kind, data), this.call);
    switch (step.verb) {
      case 'learn-spell':
        try {
          return await new TrainingHands(this.session, (kind, data) => this.notice?.(kind, data)).learn(step, going);
        } finally {
          if (this.world.target && this.session.phase === 'ready') this.session.target(null);
        }
      case 'craft':
        return new TrainingHands(this.session, (kind, data) => this.notice?.(kind, data)).craft(step, going);
      case 'pickup':
        return care.pickup(step.serial, step.amount, going);
      case 'recover-corpse': {
        const recovered = await care.recover(step.serial, going);
        if (!recovered && (await going())) this.notice?.('care', { action: 'corpse-failed' });
        return recovered;
      }
      case 'help':
        return care.help(going);
      case 'claim':
        return care.claim(going);
      case 'practice':
        try {
          return await care.practice(step, going);
        } finally {
          if (this.world.target && this.session.phase === 'ready') this.session.target(null);
        }
      case 'guards':
        return care.guards(step.serial);
      case 'clear-bank': {
        const moved = await this.withdraw([step.serial], going);
        if (moved)
          this.notice?.('care', {
            action: 'clear-bank',
            key: `cleared ${step.serial}`,
            until: Date.now() + 24 * 3_600_000
          });
        return moved;
      }
      case 'treat':
        return this.encounter?.treat(step.treatment, going) ?? false;
      case 'tame':
        return this.tame(step.serial, going);
      case 'release':
        return this.release(step.serial);
      case 'escape':
        return (
          this.encounter?.escape(
            (point, range) => this.walk({ ...point, range, running: true }, going),
            going,
            step.to
          ) ?? false
        );
      case 'war':
        if (this.world.warMode !== step.enabled) this.session.setWarMode(step.enabled);
        return true;
      case 'walk':
        return this.walk(step, going);
      case 'use': {
        const before = new Set(this.world.gumps?.values() ?? []);
        const used = await this.use(step.serial, undefined, undefined, step.gump);
        const them = this.world.entities.get(step.serial);
        if (them?.kind !== 'mobile' || !passedBy(them.properties)) return used;
        // One it passes by (a quest giver, a town crier) addressed by mistake: its menu closed unanswered.
        for (const gump of [...(this.world.gumps?.values() ?? [])].filter((g) => !before.has(g)))
          this.session.replyGump(gump.serial, gump.id, 0, []);
        return false;
      }
      case 'loot': {
        // A corpse it walked to: gone is gone; looted, it is remembered emptied.
        if (!this.world.entities.has(step.serial)) {
          this.notice?.('care', { action: 'looted', serial: step.serial });
          return false;
        }
        const took = await this.loot(step.serial, () => true);
        if (took) this.notice?.('care', { action: 'looted', serial: step.serial });
        return took;
      }
      case 'inspect':
        if (!(await this.until(() => this.world.entities.has(step.serial), 3000))) return false;
        await this.session.inspectProperties(step.serial);
        return facts(this.world.entities.get(step.serial)?.properties ?? []).weight !== undefined;
      case 'stow': {
        if (!this.world.entities.has(step.serial)) return this.gone(step.serial, 'pack');
        if (isDeathRobe(this.world.entities.get(step.serial) ?? { graphic: 0 })) return false;
        const pack = [...this.world.entities.values()].find(
          (e) => e.parent === this.world.serial && e.layer === Layer.Backpack
        );
        if (!pack) return false;
        await this.session.moveItem(step.serial, pack.serial);
        return this.until(() => this.world.entities.get(step.serial)?.parent === pack.serial, 2000);
      }
      case 'equip':
        return this.equip(step.serial, step.layer);
      case 'dismount':
        return this.dismount();
      case 'drop':
        return this.drop(step.serial, step.amount);
      case 'target':
        return this.target(step);
      case 'fight':
        return this.fight(step.serial, going, step.back);
      case 'seek':
        return this.seek(step, going);
      case 'balance': {
        const heard = new Set(this.world.journal);
        this.session.say('balance');
        return this.until(
          () =>
            this.world.journal.some(
              (entry) => !heard.has(entry) && reportedBankGold(entry.cliloc ?? 0, entry.arguments ?? '') !== undefined
            ),
          3000
        );
      }
      case 'say':
        if (step.text.toLowerCase() !== 'bank') {
          this.session.say(step.text);
          return true;
        }
        // Only a banker or minter in hearing opens it, and only to one standing still: no one about,
        // or a remembered box never shown open since its last step, and nothing is in reach.
        if (!(await this.bankerInHearing())) return false;
        this.session.say(step.text);
        if (!(await this.until(() => this.bankOpen(), 3000))) return false;
        if (!(await seeBank(this.session, going))) return false;
        {
          const items = this.toBank?.() ?? [];
          this.banked = new Set();
          if (items.length && (await this.deposit(items, going))) this.banked = new Set(items);
        }
        return true;
      case 'deposit':
        return this.deposit(step.items, going, step.amounts);
      case 'withdraw':
        return this.withdraw(step.items, going, step.amounts);
      case 'buy':
        return this.buy(step, going);
      case 'sell-to':
        return this.sellTo(step, going);
      case 'sell':
        return this.sell(step.vendor, step.items, going);
      // A menu is answered by what it is: whichever opening of it the shard has sent, each under a
      // serial of its own (ServUO Gump), once it has arrived.
      case 'gump-response': {
        const open = () => [...(this.world.gumps?.values() ?? [])].find((g) => g.id === step.gump);
        if (!open() && !(await this.until(() => !!open(), 3000))) return false;
        const gump = open();
        if (!gump) return false;
        this.session.replyGump(gump.serial, step.gump, step.button, []);
        return true;
      }
      case 'rest':
        for (const end = Date.now() + step.seconds * 1000; Date.now() < end; ) {
          if (!(await going())) return false;
          await Bun.sleep(Math.min(250, end - Date.now()));
        }
        if (this.session.refreshStatus) await this.session.refreshStatus();
        return true;
    }
  }

  // What it knows of the way to far places (reach.ts), once the land is known.
  reach?: Reach;
  // The rune it would recall by on the way there (magic-travel.ts, set by intent.ts).
  recall?: (here: { x: number; y: number }, goal: { x: number; y: number }) => number | undefined;
  // The way it chooses among those there (way.ts, set by intent.ts); without one, the shortest.
  way?: (
    from: Parameters<Reach['route']>[0],
    to: { x: number; y: number; z: number },
    seed: number
  ) => ReturnType<Reach['route']>;
  canReach?: (goal: { x: number; y: number; z?: number }) => boolean;
  notice?: (kind: string, data: object) => void;
  // A walk that did not get there: closed by the land, or only by the creatures about (`hemmed`).
  blocked?: (
    from: { x: number; y: number; z: number; map: number },
    goal: { x: number; y: number; z: number },
    hemmed: boolean
  ) => void;
  // Told when a thing of its own it reached for is not there: in its pack (or worn), or in its bank
  // box with the box open.
  missing?: (serial: number, where: 'pack' | 'bank') => void;
  // What goes to the bank: put in whenever its box opens, whatever the plan that opened it.
  toBank?: () => number[];
  private banked = new Set<number>();
  // The walk under way was stopped by the creatures about rather than by the land.
  private hemmed = false;

  // To within range: somewhere far along the way it knows (each leg walked, teleporters stepped on),
  // and with no way known there, not at all; somewhere near straight on.
  private async walk(
    goal: { x: number; y: number; z?: number; range: number; running?: boolean; flying?: boolean; trying?: boolean },
    going: () => boolean | Promise<boolean>
  ) {
    if (!goal.trying && this.canReach && !this.canReach(goal)) return false;
    const from = this.world.position && { ...this.world.position, map: this.world.map ?? 1 };
    let interrupted = false;
    const keep = async () => {
      const yes = await going();
      if (!yes) interrupted = true;
      return yes;
    };
    this.hemmed = false;
    const reached = await this.follow(goal, keep);
    if (!reached && !interrupted && from && (await keep()))
      this.blocked?.(from, { x: goal.x, y: goal.y, z: goal.z ?? from.z }, this.hemmed);
    return reached;
  }

  private async follow(
    goal: {
      x: number;
      y: number;
      z?: number;
      range: number;
      running?: boolean;
      flying?: boolean;
      any?: readonly { x: number; y: number }[];
    },
    going: () => boolean | Promise<boolean>
  ): Promise<boolean> {
    let here = this.world.position;
    if (!this.reach || !here || away(here, goal) <= FAR) return this.stepTo(goal, going);
    // By Recall to a rune it marked about there, when that is quicker than the walk (magic-travel.ts).
    const rune = this.recall?.(here, goal);
    if (rune !== undefined) {
      const before = here;
      await this.do({ verb: 'practice', skill: 'Magery', spell: 32, serial: rune, delay: 4000 }, going);
      here = this.world.position;
      if (!here) return false;
      if (away(here, before) > FAR && away(here, goal) <= FAR) return this.stepTo(goal, going);
    }
    // At the height it is going to when that is known (a spawner's), else at its own.
    const plan = (at: NonNullable<typeof here>) =>
      this.way?.(
        at,
        { x: goal.x, y: goal.y, z: goal.z ?? at.z },
        routeSeed(goal, Date.now(), this.world.serial ?? 0)
      ) ??
      this.reach?.route(
        at,
        { x: goal.x, y: goal.y, z: goal.z ?? at.z },
        routeSeed(goal, Date.now(), this.world.serial ?? 0)
      );
    let route = plan(here);
    // No way at all from where it believes it stands: a step's answer carries no height, so that may
    // be its own guess; it asks the shard where it is before giving up on the way.
    if (!route && (await this.session.resyncPosition())) {
      here = this.world.position;
      route = here ? plan(here) : undefined;
    }
    if (!route || !here) return false;
    let last: { x: number; y: number } = here;
    for (const [i, leg] of route.legs.entries()) {
      if (leg.kind === 'gate') {
        if (!(await takeMoongate(this.session, leg, (goal, going) => this.stepTo(goal, going), going))) return false;
        // Put somewhere else by the gate: where exactly, as the shard has it.
        await this.session.resyncPosition();
        last = this.world.position ?? leg;
        const other = nearer(goal, last, FAR);
        if (other) return this.follow(other, going);
        continue;
      }
      if (leg.kind === 'teleport') {
        // The shard moves it the moment it stands there: the step onto it is done once it is gone
        // from beside it, not when it stands on the tile it was taken from.
        const sent = () => away(this.world.position ?? leg, leg) > 1;
        await this.stepTo({ x: leg.x, y: leg.y, range: 0 }, async () => !sent() && (await going()));
        if (!sent() && !(await this.until(sent, 3000))) return false;
        await this.session.resyncPosition();
        last = this.world.position ?? leg;
        const other = nearer(goal, last, FAR);
        if (other) return this.follow(other, going);
        continue;
      }
      const final = i === route.legs.length - 1;
      if (
        !final &&
        this.terrain?.geometry?.houses?.some(
          (house) => leg.x >= house.minX && leg.x <= house.maxX && leg.y >= house.minY && leg.y <= house.maxY
        )
      )
        continue;
      const beforeTeleport = route.legs[i + 1]?.kind === 'teleport';
      // Waypoints a walk apart: between them the route search finds its own line.
      if (!final && !beforeTeleport && away(last, leg) < FAR) continue;
      if (!(await this.stepTo(final ? goal : { x: leg.x, y: leg.y, range: beforeTeleport ? 1 : 4 }, going)))
        return false;
      last = this.world.position ?? leg;
    }
    return true;
  }

  // Along a route search to within range. A closed door in the way is opened; a step still refused
  // is something in the way, routed round on the next try.
  private async stepTo(
    goal: { x: number; y: number; range: number; running?: boolean; flying?: boolean },
    going: () => boolean | Promise<boolean>
  ) {
    const flying =
      goal.flying ??
      motion(
        bodyOnScreen(this.world),
        Math.max(0, away(this.world.position ?? goal, goal) - goal.range),
        this.locomotion
      ).flying;
    if (flying !== undefined && !!((this.world.entities.get(this.world.serial ?? -1)?.flags ?? 0) & 4) !== flying) {
      this.session.toggleFlying();
      if (
        !(await this.until(
          () => !!((this.world.entities.get(this.world.serial ?? -1)?.flags ?? 0) & 4) === flying,
          3500
        ))
      )
        return false;
    }
    await this.ride(goal, going);
    const refusals = new Set<string>();
    for (let progress = true; progress && (await going()); ) {
      const blockedBefore = refusals.size;
      const here = this.world.position;
      if (!here) return false;
      if (away(here, goal) <= goal.range) return true;
      const around = this.encounter?.blocked() ?? new Set<string>();
      const blocked = new Set([...refusals, ...around]);
      const path = this.terrain
        ? await this.terrain.pathAsync(here, goal, goal.range, blocked, undefined, undefined, true)
        : [{ x: goal.x, y: goal.y, z: here.z }];
      if (!path?.length) {
        // Closed only by the creatures about, not by the land: no failed route, just not now.
        if (
          around.size &&
          this.terrain &&
          (await this.terrain.pathAsync(here, goal, goal.range, refusals, undefined, undefined, true))?.length
        )
          this.hemmed = true;
        return false;
      }
      let stopped = false;
      for (const next of path) {
        if (!(await going())) return false;
        if (this.encounter?.blocked().has(`${next.x},${next.y}`)) break;
        const at = this.world.position;
        if (!at) return false;
        if (at.x === next.x && at.y === next.y) continue;
        const direction = directionTo(at, next);
        const mode = motion(bodyOnScreen(this.world), Math.max(0, away(at, goal) - goal.range), this.locomotion);
        const running = goal.running ?? mode.running;
        // A step in a new direction first turns to face it.
        if (at.direction !== direction && !(await this.session.walk(direction, undefined, running))) {
          refusals.add(`${next.x},${next.y}`);
          stopped = true;
          // Refused: where it stands is the shard's word now, not the client's guess (0x22).
          await this.session.resyncPosition();
          break;
        }
        const began = Date.now();
        const stamina = this.world.status?.stamina;
        if (
          !(await this.session.walk(direction, next.z, running)) &&
          !(await this.throughDoor(next, direction, running))
        ) {
          refusals.add(`${next.x},${next.y}`);
          stopped = true;
          await this.session.resyncPosition();
          break;
        }
        const moved = this.world.position;
        const tiles = moved ? away(at, moved) : 0;
        if (tiles)
          this.locomotion?.observed(
            mode.key.replace(/(?:run|walk)$/, running ? 'run' : 'walk'),
            tiles,
            (Date.now() - began) / 1000,
            stamina === undefined ? 0 : stamina - (this.world.status?.stamina ?? stamina)
          );
      }
      const there = this.world.position ?? here;
      if (away(there, goal) <= goal.range) return true;
      progress = (stopped && refusals.size > blockedBefore) || there.x !== here.x || there.y !== here.y;
    }
    return false;
  }

  // Into its hand: whatever it holds there (and a shield, for a two-handed tool) goes to its pack first.
  // A weapon whose hover says "two-handed weapon" (1061171) takes both hands, whatever the client's
  // tiles say (a crossbow's tile is one-handed; ServUO's Layer is TwoHanded).
  private async equip(serial: number, given: number) {
    if (!this.world.entities.has(serial)) return this.gone(serial, 'pack');
    const layer = this.world.entities.get(serial)?.properties?.some((p) => p.cliloc === 1061171)
      ? Layer.TwoHanded
      : given;
    if (isDeathRobe(this.world.entities.get(serial) ?? { graphic: 0 })) return false;
    const world = this.world;
    const pack = [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Backpack);
    if (!pack || !layer) return false;
    const freeing = layer === Layer.TwoHanded ? [Layer.OneHanded, Layer.TwoHanded] : [layer];
    // A one-handed weapon needs the other hand free of a two-handed one (a shield may stay).
    const twoHandedWeapon = (held: { kind: string; graphic: number; layer?: number }) =>
      layer === Layer.OneHanded &&
      held.layer === Layer.TwoHanded &&
      held.kind === 'item' &&
      identify(held as Parameters<typeof identify>[0]).every((type) => skillOf(type) !== undefined);
    for (const held of [...world.entities.values()])
      if (
        held.parent === world.serial &&
        held.layer !== undefined &&
        (freeing.includes(held.layer) || twoHandedWeapon(held)) &&
        held.serial !== serial
      )
        await this.session.moveItem(held.serial, pack.serial);
    // Refused, it is never offered to be worn again; nor any of its kind when the shard says whom it is
    // for (only females, males, elves, gargoyles).
    const heard = new Set(world.journal ?? []);
    const refused = () =>
      this.notice?.('wear-refused', {
        serial,
        reason: world.journal?.find((e) => !heard.has(e) && WEAR_REASONS.has(e.cliloc ?? 0))?.cliloc
      });
    try {
      await this.session.equipItem(serial, layer);
    } catch (error) {
      if (error instanceof CommandRejected) refused();
      throw error;
    }
    if (await this.until(() => world.entities.get(serial)?.parent === world.serial, 2000)) return true;
    refused();
    return false;
  }

  // Putting something down on the tile it stands on, at the height the shard has for it.
  private async drop(serial: number, amount?: number) {
    if (!this.world.entities.has(serial)) return this.gone(serial, 'pack');
    await this.session.resyncPosition();
    await this.session.dropAtFeet(serial, undefined, amount);
    return !this.world.entities.get(serial)?.parent;
  }

  // On foot with its mount in view and far enough to go: onto it first, riding being the faster way
  // (ServUO: a step every 0.2 seconds mounted, 0.4 on foot) once the steps it saves outweigh the
  // second or so each of getting on and, later, off.
  private async ride(goal: { x: number; y: number; range: number }, going: () => boolean | Promise<boolean>) {
    if (GARGOYLE_BODIES.has(this.world.entities.get(this.world.serial ?? -1)?.graphic ?? 0)) return;
    const here = this.world.position;
    const known = this.mount();
    // Not yet knowing its own mount, the one standing nearest may be (its horse follows it about): a
    // player finds out by trying it. The shard lets only its owner ride it.
    const mount =
      known ??
      (here
        ? [...this.world.entities.values()]
            .filter(
              (e) =>
                e.kind === 'mobile' &&
                isKind(identify(e as Parameters<typeof identify>[0]).join('/'), 'BaseMount') &&
                !this.notMine.has(e.serial) &&
                e.position &&
                away(here, e.position) <= 12
            )
            .sort((a, b) => away(here, a.position ?? here) - away(here, b.position ?? here))[0]?.serial
        : undefined);
    const at = mount === undefined ? undefined : this.world.entities.get(mount)?.position;
    const saved = (away(here ?? goal, goal) - goal.range - away(here ?? goal, at ?? goal)) * (0.4 - 0.2);
    if (mount === undefined || !here || !at || this.riding() || saved <= 2) return;
    if (away(here, at) > 1) {
      const path = this.terrain ? await this.terrain.pathAsync(here, at, 1) : [];
      for (const next of path ?? []) {
        const now = this.world.position;
        if (!(await going()) || !now || !(await this.session.walk(directionTo(now, next), next.z))) return;
      }
    }
    const heard = this.world.heard;
    this.session.use(mount);
    const refused = () => heardSince(this.world, heard, [notYours, wildMount]);
    await this.until(() => this.riding() || refused(), 3000);
    // Not its own (or not tame): left be from now on.
    if (!this.riding() && known === undefined) this.notMine.add(mount);
  }

  private riding() {
    const world = this.world;
    return [...world.entities.values()].some((e) => e.parent === world.serial && e.layer === Layer.Mount);
  }

  // Off its mount: using itself while riding.
  private async dismount() {
    const world = this.world;
    if (!this.riding() || world.serial === null) return true;
    this.session.use(world.serial);
    return this.until(() => !this.riding(), 3000);
  }

  // A closed door on the tile it was refused: opened, and the step tried again.
  private async throughDoor(next: { x: number; y: number }, direction: number, running: boolean) {
    const door = [...this.world.entities.values()].find(
      (e) => e.kind === 'item' && mayBeDoor(e, this.terrain) && e.position?.x === next.x && e.position.y === next.y
    );
    if (!door) return false;
    this.session.use(door.serial);
    await Bun.sleep(500);
    return this.session.walk(direction, undefined, running);
  }

  // Using an item; a tool brings up a cursor for what to use it on, or a menu of what it offers
  // (`menu`: the gump this use opens, already open from the last time it did). The shard's pace is
  // kept: told to wait, it waits as long as it took and tries once more.
  private async use(serial: number, ready = () => !!this.world.target, going = () => true, menu?: number) {
    if (!this.world.entities.has(serial)) return this.gone(serial, 'pack');
    const open =
      menu === undefined ? undefined : () => [...(this.world.gumps?.values() ?? [])].some((g) => g.id === menu);
    for (let tries = 0; tries < 2 && going(); tries++) {
      const asked = Date.now();
      const heard = this.world.heard;
      const opened = new Set(this.world.gumps?.values() ?? []);
      const replied = () =>
        [...(this.world.gumps?.values() ?? [])].some((g) => !opened.has(g) && (menu === undefined || g.id === menu)) ||
        !!open?.();
      this.session.use(serial);
      const settled = await this.until(
        () => !going() || ready() || replied() || this.world.journalSince(heard).some((e) => e.cliloc === busy),
        3000
      );
      if (!going()) return false;
      if (ready() || replied()) return true;
      // Nothing at all came of using its own thing: no target, no menu, no word. That kind of thing is
      // not used that way (a Scythe on a tree).
      const name = this.call(serial);
      if (!settled && menu === undefined && name?.startsWith('my '))
        this.notice?.('care', { action: 'no-target', name: name.slice(3) });
      if (!settled || !this.world.journalSince(heard).some((e) => e.cliloc === busy)) return settled;
      await Bun.sleep(Date.now() - asked + 500);
    }
    return false;
  }

  // Answering the cursor, then waiting for the world to answer back (a message, something gained).
  private async target(step: Extract<Step, { verb: 'target' }>) {
    if (!this.world.target) return false;
    const heard = this.world.heard;
    // What lies there as an item (a decorated forge) is aimed at as that item: the map has no such tile.
    const lying =
      step.serial === undefined && step.graphic !== undefined
        ? [...this.world.entities.values()].find(
            (e) =>
              e.kind === 'item' &&
              e.parent === undefined &&
              e.graphic === step.graphic &&
              e.position?.x === step.x &&
              e.position?.y === step.y
          )?.serial
        : undefined;
    const serial = step.serial ?? lying;
    this.session.target(
      serial !== undefined
        ? { serial, x: 0, y: 0, z: 0, graphic: 0 }
        : { serial: 0, x: step.x ?? 0, y: step.y ?? 0, z: step.z ?? 0, graphic: step.graphic ?? 0 }
    );
    // The tool's targeting prompt is not a harvest result.
    const answered = await this.until(() => this.world.journalSince(heard).some((e) => e.cliloc !== 503033), 8000);
    if (!answered) return false;
    return true;
  }

  private async sellTo(step: Extract<Step, { verb: 'sell-to' }>, going: () => boolean | Promise<boolean>) {
    // One whose title names the trade; else, until its title is read, a person standing where that
    // trade's spawner keeps it. A title naming another trade rules a person out.
    const titled = (e: { properties?: readonly { cliloc: number }[] }) =>
      !!e.properties?.some((p) => p.cliloc === 1050045);
    const trades = (e: { serial: number }) =>
      !!this.call(e.serial)
        ?.split('/')
        .some((type) => step.types.includes(type));
    const people = (range: number) =>
      [...this.world.entities.values()].filter(
        (e) => e.kind === 'mobile' && e.position && away(this.world.position ?? step, e.position) <= range
      );
    const seller = () =>
      people(reach).find(trades) ??
      people(reach).find(
        (e) =>
          this.call(e.serial) === 'Person' && !titled(e) && e.position && away(e.position, step) <= (step.range ?? 0)
      );
    await this.walk({ ...step, range: 0 }, () => !seller() && going());
    let vendor = seller();
    if (this.session.inspectProperties && (!vendor || !titled(vendor)))
      for (const person of people(18).filter((e) => !titled(e))) await this.session.inspectProperties(person.serial);
    vendor = seller();
    const trader = people(18).find(trades)?.position;
    if (!vendor && trader) {
      await this.walk({ ...trader, range: reach }, () => !seller() && going());
      vendor = seller();
    }
    if (!vendor) return false;
    const pack = [...this.world.entities.values()].find(
      (e) => e.parent === this.world.serial && e.layer === Layer.Backpack
    );
    const carried = new Set(pack ? descendants(this.world.entities.values(), pack.serial).map((e) => e.serial) : []);
    const items = [...this.world.entities.values()].filter(
      (e) =>
        carried.has(e.serial) &&
        e.parent !== this.world.serial &&
        !step.except?.includes(e.serial) &&
        !isDeathRobe(e) &&
        this.call(e.serial)?.startsWith('my ') &&
        step.names.some((name) =>
          name.split('/').some((type) => this.call(e.serial)?.slice(3).split('/').includes(type))
        )
    );
    return this.sell(
      vendor.serial,
      items.map((e) => e.serial)
    );
  }

  private async seek(step: Extract<Step, { verb: 'seek' }>, going: () => boolean | Promise<boolean>) {
    const target = () =>
      [...this.world.entities.values()]
        .filter(
          (e) =>
            e.kind === 'mobile' &&
            e.serial !== this.world.serial &&
            e.position &&
            this.call(e.serial)?.split('/').includes(step.kind) &&
            // One it can see: the shard takes no attack on one out of its sight (Mobile.CheckAttack).
            this.terrain?.sight?.(this.world.position ?? step, e.position) !== false
        )
        .sort(
          (a, b) =>
            away(this.world.position ?? step, a.position ?? step) -
            away(this.world.position ?? step, b.position ?? step)
        )[0];
    const arrived = !target() && (await this.walk({ ...step, range: step.range }, () => !target() && going()));
    const seen = target();
    // There, with none of its kind about: the going is done, and what it sees there is what it next
    // weighs (the spawner's kind is remembered gone).
    if (!seen) return arrived;
    return this.fight(seen.serial, going);
  }

  // Attacking, and staying beside it until it falls, leaves, is out of reach or is given up.
  // Fighting back, it stays on what is already fighting it whether or not it would have chosen to.
  private async fight(serial: number, going: () => boolean | Promise<boolean>, back = false) {
    if (this.world.entities.get(serial)?.kind !== 'mobile') return false;
    if (this.encounter?.mayAttack(serial) === false || (!back && this.encounter?.allows(serial) === false)) {
      if (this.world.warMode) this.session.setWarMode(false);
      return false;
    }
    const started = Date.now();
    try {
      const target = this.world.entities.get(serial)?.position;
      const start = this.world.position;
      if (!target || !start || (away(start, target) > 1 && !(await this.walk({ ...target, range: 1 }, going))))
        return false;
      // Gone while it closed in: fallen (a death seen) is done, out of view is given up.
      if (!this.world.entities.has(serial)) return this.world.deaths?.has(serial) ?? false;
      await this.session.attack(serial);
      while (this.world.entities.has(serial) && (await going())) {
        if (!back && this.encounter?.allows(serial) === false) return false;
        const them = this.world.entities.get(serial)?.position;
        const here = this.world.position;
        if (!them || !here) break;
        // Out of reach and no way to close in: it gives up.
        if (away(here, them) > 1 && !(await this.walk({ x: them.x, y: them.y, range: 1 }, going))) return false;
        await Bun.sleep(500);
        if (this.world.combatant !== serial && this.world.entities.has(serial)) await this.session.attack(serial);
      }
    } finally {
      // The fight over, won or not, out of war mode, as a player sheathes.
      if (this.world.warMode && this.session.phase === 'ready') this.session.setWarMode(false);
    }
    if (this.world.entities.has(serial)) return false;
    const corpse = this.world.deaths?.get(serial)?.corpse;
    if (corpse !== undefined) {
      const safe = () =>
        this.canFollowThrough() &&
        ![...(this.world.swings?.entries() ?? [])].some(
          ([attacker, swing]) =>
            swing.target === this.world.serial && swing.at >= started && this.world.entities.has(attacker)
        );
      if (safe()) await this.loot(corpse, safe);
      else {
        // Still struck: the kill is left for now, and gone back to (looting.ts).
        const at = this.world.entities.get(corpse)?.position ?? this.world.position;
        if (at)
          this.notice?.('care', {
            action: 'corpse-skipped',
            serial: corpse,
            x: at.x,
            y: at.y,
            map: this.world.map ?? 1,
            name: `Corpse of ${this.call(serial)?.split('/')[0] ?? 'a kill'}`
          });
      }
    }
    return true;
  }

  // The corpse of what it just killed: opened, and whatever in it is worth something taken into its
  // pack, gold first, as long as the pack has room (the shard refuses more).
  private async loot(serial: number, going: () => boolean) {
    const world = this.world;
    await this.until(() => !going() || !!world.entities.get(serial)?.position, 2000);
    const at = world.entities.get(serial)?.position;
    const pack = [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Backpack);
    if (!at || !pack || !going() || (world.status && world.status.weight >= world.status.maxWeight)) return false;
    if (!(await this.walk({ ...at, range: reach }, going))) return false;
    const heard = world.heard;
    const opened = await this.use(serial, () => [...world.entities.values()].some((e) => e.parent === serial), going);
    // The shard answers whether it may loot here (ServUO Corpse.Open, CheckLoot): not its to loot, or
    // only as a criminal. Either way it takes nothing, and never tries that corpse again.
    const answer = world.journalSince?.(heard)?.find((e) => [1005035, 1005036, 1010049].includes(e.cliloc ?? 0));
    if (answer) {
      this.notice?.('care', { action: 'loot-forbidden', serial, reason: answer.cliloc });
      return false;
    }
    if (!opened) return false;
    const inside = [...world.entities.values()]
      .filter((e) => e.parent === serial && !isDeathRobe(e) && this.worth(e.serial) > 0)
      .sort(
        (a, b) => (this.call(b.serial)?.startsWith('Gold') ? 1 : 0) - (this.call(a.serial)?.startsWith('Gold') ? 1 : 0)
      );
    for (const item of inside) {
      if (!(await going()) || (world.status && world.status.weight >= world.status.maxWeight)) break;
      // A lift the shard refuses (the corpse another's, the item gone) ends the looting, not the kill.
      const refused = await this.session.moveItem(item.serial, pack.serial).then(
        () => undefined,
        (error: Error) => error.message
      );
      if (refused) {
        this.notice?.('care', { action: 'loot-refused', serial: item.serial, reason: refused });
        break;
      }
    }
    return true;
  }

  // From whoever near it sells it, as a player asks: the people nearest first, each one's context
  // menu looked at for a buy entry, its selling list read for the item, and one bought (the shard
  // takes the gold from its pack or its bank).
  private async buy(step: Extract<Step, { verb: 'buy' }>, going: () => boolean | Promise<boolean>) {
    const world = this.world;
    const here = world.position;
    const pack = [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Backpack);
    if (!here || !pack) return false;
    const near = () =>
      [...world.entities.values()].filter(
        (e) => e.kind === 'mobile' && e.serial !== world.serial && e.position && away(here, e.position) <= 18
      );
    // A vendor, not whoever stands nearer (a passer-by, a horse): one whose title is not read yet
    // is read first, as a player hovers over the shopkeeper.
    const titled = (e: { properties?: readonly { cliloc: number }[] }) =>
      !!e.properties?.some((p) => p.cliloc === 1050045);
    // Else, until its title is read, a person standing where that vendor stands (as selling does).
    const vendor = (e: { serial: number; position?: { x: number; y: number }; properties?: { cliloc: number }[] }) =>
      trades(this.call(e.serial)).some((type) => vendorTypes.has(type)) ||
      (!!step.at && this.call(e.serial) === 'Person' && !titled(e) && !!e.position && away(e.position, step.at) <= 2);
    if (!near().some(vendor) && this.session.inspectProperties)
      for (const person of near().filter((e) => !titled(e))) await this.session.inspectProperties(person.serial);
    const people = near()
      .filter(vendor)
      // The kind it walked to first.
      .sort(
        (a, b) =>
          Number(!this.walkedTo(a.serial, step.types)) - Number(!this.walkedTo(b.serial, step.types)) ||
          away(here, a.position ?? here) - away(here, b.position ?? here)
      );
    for (const vendor of people) {
      if (!(await going())) return false;
      if (
        vendor.position &&
        away(world.position ?? here, vendor.position) > 2 &&
        !(await this.walk({ ...vendor.position, range: 2 }, going))
      )
        continue;
      const entry = (await this.session.context(vendor.serial)).find((e) => e.cliloc === Actions.buy && !(e.flags & 1));
      if (!entry) continue;
      // The list arrives keyed by the vendor's stock containers, not by the vendor.
      world.buyOffers.clear();
      const listed = world.received.get(Opcode.vendorBuyList) ?? 0;
      this.session.selectContext(vendor.serial, entry.index);
      if (!(await this.until(() => (world.received.get(Opcode.vendorBuyList) ?? 0) > listed, 2500))) continue;
      const looking = [...world.buyOffers.values()]
        .flat()
        .filter((o) => world.entities.get(o.serial)?.graphic === step.graphic);
      // What looks alike is told apart by its hover, as a player hovers over the list.
      if (step.item && this.session.inspectProperties)
        for (const o of looking) await this.session.inspectProperties(o.serial);
      const offer = looking
        .filter((o) => {
          const item = world.entities.get(o.serial);
          return !step.item || (item?.kind === 'item' && isKind(identify(item).join('/'), step.item));
        })
        .sort((a, b) => a.price - b.price)[0];
      if (!offer || (step.training && offer.price > step.price)) continue;
      const amount = Math.min(
        step.amount ?? 1,
        world.entities.get(offer.serial)?.amount ?? 1,
        await this.room(pack.serial, offer.serial)
      );
      if (amount < 1 || !(await going())) return false;
      await this.session.purchaseItem(vendor.serial, offer.serial, pack.serial, amount, offer.price * amount);
      if (step.training) this.notice?.('care', { action: 'training-spent', amount: offer.price * amount });
      return true;
    }
    return false;
  }

  private walkedTo(serial: number, types: readonly string[] | undefined) {
    return !!types && trades(this.call(serial)).some((type) => types.includes(type));
  }

  // How many of a vendor's item its backpack takes: what the shard cannot fit there it drops at its feet.
  private async room(pack: number, item: number) {
    const world = this.world;
    if (this.session.inspectProperties) await this.session.inspectProperties(pack, true);
    const contents = facts(world.entities.get(pack)?.properties ?? []).contents;
    const unit = facts(world.entities.get(item)?.properties ?? []).weight;
    if (contents && contents.max !== undefined && contents.count >= contents.max) return 0;
    let room = Number.POSITIVE_INFINITY;
    if (unit !== undefined && unit > 0) {
      if (contents?.weight !== undefined && contents.maxWeight !== undefined)
        room = Math.floor((contents.maxWeight - contents.weight + 1e-9) / unit);
      if (world.status) room = Math.min(room, Math.floor((world.status.maxWeight - world.status.weight + 1e-9) / unit));
    }
    return Math.max(0, room);
  }

  // Out of its bank box into its pack once the banker opens it.
  private async withdraw(items: number[], going: () => boolean | Promise<boolean>, amounts?: Record<number, number>) {
    const world = this.world;
    const box = () => [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Bank);
    const pack = [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Backpack);
    if (!pack || !(await this.until(() => this.bankOpen(), 3000))) return false;
    for (const serial of items) {
      if (!(await going())) return false;
      // The box's contents follow its opening; what is not among them is gone (things.ts `listed`).
      await this.until(() => world.entities.has(serial), 1000);
      let item = world.entities.get(serial);
      if (!item) return this.gone(serial, 'bank');
      if (world.status && !item.properties) {
        await this.session.inspectProperties(serial);
        item = world.entities.get(serial);
      }
      if (!item) return false;
      const total = item.amount ?? 1;
      let amount = Math.min(total, amounts?.[serial] ?? total);
      if (world.status) {
        const weight = facts(item.properties ?? []).weight;
        if (weight === undefined) return false;
        const unit = weight / total;
        if (unit > 0)
          amount = Math.min(
            amount,
            Math.max(0, Math.floor((world.status.maxWeight - world.status.weight + 1e-9) / unit))
          );
      }
      if (amount <= 0 || (amounts?.[serial] !== undefined && amount < (amounts[serial] as number))) return false;
      const bank = box();
      if (!bank) return false;
      // The shard stacks what is dropped onto a like stack already in the pack: then that stack holds it.
      const stacks = () =>
        [...world.entities.values()].filter(
          (e) => e.parent === pack.serial && e.serial !== serial && e.graphic === item.graphic && e.hue === item.hue
        );
      const before = new Map(stacks().map((e) => [e.serial, e.amount ?? 1]));
      const holder = () =>
        world.entities.get(serial)?.parent === pack.serial
          ? serial
          : stacks().find((e) => (e.amount ?? 1) >= (before.get(e.serial) ?? 0) + amount)?.serial;
      await this.session.moveItem(serial, pack.serial, amount < total ? amount : undefined);
      if (!(await this.until(() => holder() !== undefined, 2000))) return false;
      if (this.session.refreshStatus) await this.session.refreshStatus();
      if (this.session.inspectProperties) await this.session.inspectProperties(bank.serial, true);
      if (world.status && world.status.weight > world.status.maxWeight) {
        const held = holder();
        if (held !== undefined) await this.session.moveItem(held, bank.serial, held === serial ? undefined : amount);
        if (this.session.refreshStatus) await this.session.refreshStatus();
        return false;
      }
    }
    return true;
  }

  // Its bank box as the shard last showed it open, which any step of its own closes.
  private bankOpen() {
    const box = [...this.world.entities.values()].find((e) => e.parent === this.world.serial && e.layer === Layer.Bank);
    return !!box && !!this.world.shown?.has(box.serial);
  }

  // A banker or minter within earshot, its title read first where it is not known yet.
  private async bankerInHearing() {
    const near = () =>
      [...this.world.entities.values()].filter(
        (e) =>
          e.kind === 'mobile' &&
          e.position &&
          away(this.world.position ?? e.position, e.position) <= BANKER_SPEECH_RANGE
      );
    const banker = () =>
      near().some((e) =>
        this.call(e.serial)
          ?.split('/')
          .some((type) => type === 'Banker' || type === 'Minter')
      );
    if (banker()) return true;
    if (this.session.inspectProperties)
      for (const person of near().filter((e) => !e.properties && this.call(e.serial) === 'Person'))
        await this.session.inspectProperties(person.serial);
    return banker();
  }

  // Into its bank box once the banker opens it.
  private async deposit(items: number[], going: () => boolean | Promise<boolean>, amounts?: Record<number, number>) {
    const world = this.world;
    const box = () => [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Bank);
    if (!(await this.until(() => this.bankOpen(), 3000))) return false;
    for (const serial of items) {
      const bank = box();
      if (!(await going()) || !bank) return false;
      if (this.banked.has(serial)) continue;
      if (!world.entities.has(serial)) return this.gone(serial, 'pack');
      const item = world.entities.get(serial);
      if (!item || isDeathRobe(item)) return false;
      if (this.session.inspectProperties) await this.session.inspectProperties(bank.serial, true);
      const capacity = bankCount(world.entities.values(), world.entities.get(bank.serial) ?? bank);
      const added = 1 + descendants(world.entities.values(), serial).length;
      if (capacity.count + added > capacity.max) return false;
      await this.session.moveItem(serial, bank.serial, amounts?.[serial]);
      if (
        !(await this.until(
          () => !world.entities.has(serial) || world.entities.get(serial)?.parent === bank.serial,
          2000
        ))
      )
        return false;
      if (this.session.inspectProperties) await this.session.inspectProperties(bank.serial, true);
    }
    return true;
  }

  // A vendor's buying list from its context menu, and every offered stack of what it meant to sell.
  private async sell(vendor: number, items: number[], going: () => boolean | Promise<boolean> = () => true) {
    if (!items.length) return false;
    const world = this.world;
    // A vendor buys no container with anything inside (ServUO BaseVendor): its contents (a crafted
    // crate's key) come out into the pack first, which holds them already.
    const pack = [...world.entities.values()].find((e) => e.parent === world.serial && e.layer === Layer.Backpack);
    for (const inside of [...world.entities.values()].filter((e) => e.parent !== undefined && items.includes(e.parent)))
      if (pack && (await going())) await this.session.moveItem(inside.serial, pack.serial);
    const remaining = new Set(items);
    while (remaining.size) {
      if (!(await going())) return false;
      const entry = (await this.session.context(vendor)).find((e) => e.cliloc === Actions.sell && !(e.flags & 1));
      if (!entry) return false;
      world.sellOffers.delete(vendor);
      const heard = new Set(world.journal);
      const refused = () => world.journal.some((e) => !heard.has(e) && e.serial === vendor && e.text === notInterested);
      this.session.selectContext(vendor, entry.index);
      if (!(await this.until(() => world.sellOffers.has(vendor) || refused(), 2500))) return false;
      if (refused()) {
        const until = Date.now() + 10 * 60_000;
        for (const serial of remaining) this.notice?.('care', { action: 'unsold', key: `sell ${serial}`, until });
        return false;
      }
      const offers = (this.world.sellOffers.get(vendor) ?? [])
        .filter(
          (o) =>
            remaining.has(o.serial) && o.price > 0 && !isDeathRobe(this.world.entities.get(o.serial) ?? { graphic: 0 })
        )
        .slice(0, 99);
      if (!offers.length) return false;
      await this.session.sell(
        vendor,
        offers.map((o) => ({ serial: o.serial, amount: o.amount }))
      );
      for (const offer of offers) remaining.delete(offer.serial);
    }
    return true;
  }

  // Animal Taming on a creature: the skill's cursor answered with it, then the shard's word at the
  // end of the 9 to 12 seconds a try takes (ServUO AnimalTaming): accepted as master, or not.
  private async tame(serial: number, going: () => boolean | Promise<boolean>) {
    if (!this.world.entities.has(serial)) return false;
    const heard = this.world.heard;
    this.session.useSkill(skillId('AnimalTaming'));
    if (!(await this.until(() => !!this.world.target, 3000))) return false;
    this.session.target({ serial, x: 0, y: 0, z: 0, graphic: 0 });
    for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(250)) {
      const said = this.world.journalSince(heard).map((e) => e.cliloc);
      if (said.some((cliloc) => cliloc !== undefined && tamed.has(cliloc))) return true;
      if (said.some((cliloc) => cliloc !== undefined && untamed.has(cliloc))) return false;
      if (!(await going())) return false;
    }
    return false;
  }

  // Its pet named and told "release", and the shard's question whether it is sure answered with its
  // CONTINUE (ServUO BaseAI 0x16D, ConfirmReleaseGump 1046257, button 2).
  private async release(serial: number) {
    const name = this.world.entities.get(serial)?.name;
    if (!name) return false;
    const before = new Set(this.world.gumps?.keys() ?? []);
    this.session.say(`${name} release`);
    const asked = () =>
      [...(this.world.gumps?.entries() ?? [])].find(
        ([key, g]) => !before.has(key) && g.layout.includes('1046257')
      )?.[1];
    if (!(await this.until(() => !!asked(), 3000))) return false;
    const gump = asked();
    if (!gump) return false;
    this.session.replyGump(gump.serial, gump.id, 2, []);
    this.notice?.('care', { action: 'released', serial });
    return true;
  }

  private gone(serial: number, where: 'pack' | 'bank') {
    this.missing?.(serial, where);
    return false;
  }

  private async until(done: () => boolean, ms: number) {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (done()) return true;
    return done();
  }
}
