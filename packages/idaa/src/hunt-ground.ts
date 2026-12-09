import type { Turn, World } from './act';
import { type DecisionProvider, type JsonValue, noul } from './ai/types';
import { characterKey } from './creature-judge';
import type { ActiveIntent } from './intent';
import type { WorldPerception } from './perception';
import { chebyshevDistance, perceptionToState } from './perception';
import { sleepAbortable } from './resident';
import { whereabouts } from './whereabouts';

// How many of the nearest grounds are weighed against one another.
const NEAREST_GROUNDS = 8;

/** No prey in sight: go to a hunting ground the model picks, and sweep it for prey. */
export async function seekHuntingGround(r: World, activeIntent: ActiveIntent, perception: WorldPerception, turn: Turn) {
  const {
    session,
    provider,
    store,
    logger,
    characterId,
    shardKey,
    signal,
    worldMap,
    way,
    creatureJudge,
    groundAnswers,
    closedGates,
    logFailure,
    recordHuntingGroundOutcome,
    dynamicWorldItems,
    shouldContinue,
    requestMissingNames,
    emoteAction,
    currentPerception,
    runTowardGoal,
    travelToward
  } = r;
  const { unreachableSerials } = turn;
  // Sought only from a known spot.
  if (!perception.self.position) return;
  // The ground chosen is kept from one hunt to the next until it is found empty.
  if (!activeIntent.huntingGround && r.keptGround) activeIntent.huntingGround = { ...r.keptGround };
  let groundKey = '';
  if (!activeIntent.huntingGround) {
    const grounds = perception.huntingGrounds;
    // Asked again only when something that could change the choice has changed.
    groundKey = JSON.stringify([
      characterKey(perception),
      [...closedGates].sort(),
      grounds.map((g) => [g.name, g.recentlyEmpty, g.creatures.map((c) => creatureJudge.levels.get(c) ?? '')])
    ]);
    const remembered = groundAnswers.get(groundKey);
    const known = remembered ? grounds.find((g) => g.name === remembered) : undefined;
    if (known) activeIntent.huntingGround = { name: known.name, x: known.x, y: known.y };
  }
  if (!activeIntent.huntingGround) {
    const grounds = groundsToWeigh(perception.huntingGrounds, NEAREST_GROUNDS, r.keptGround?.name);
    if (grounds.length >= 2) {
      await creatureJudge
        .judge(
          provider,
          perception,
          grounds.flatMap((g) => g.creatures)
        )
        .catch(logFailure('creature judgement'));
      // How far each ground really is: the steps of the way there, moongates and teleporters
      // included, not the straight line across the map.
      const from = perception.self.position;
      const ways = new Map(
        grounds.map((g) => {
          // Measured unstretched: a walk's random variety is for taking the way, not for how far it is.
          const route = way?.route(from, { x: g.x, y: g.y, z: from.z }, 0, closedGates);
          return [
            g.name,
            route
              ? {
                  steps: route.steps,
                  gates: route.legs.flatMap((l) => (l.kind === 'gate' ? [`${l.from} to ${l.to}`] : []))
                }
              : null
          ] as const;
        })
      );
      const wayText = (name: string) => {
        const w = ways.get(name);
        if (!w) return 'no known way there';
        return `~${w.steps} steps${w.gates.length > 0 ? ` by moongate (${w.gates.join(', ')})` : ''}`;
      };
      const candidates = grounds
        .filter((g) => ways.get(g.name))
        .sort((a, b) => (ways.get(a.name)?.steps ?? 0) - (ways.get(b.name)?.steps ?? 0))
        .map((g) => ({
          name: g.name,
          facts: groundFacts({
            where: whereabouts(way, from, g),
            way: wayText(g.name),
            creatures: g.creatures.map((type) => `${type} (${creatureJudge.levels.get(type) ?? 'not judged yet'})`),
            kills: g.kills,
            emptyVisits: g.emptyVisits,
            recentlyEmpty: g.recentlyEmpty
          })
        }));
      const pick = await pickGround(provider, perceptionToState(perception), candidates, (line) => logger.agent(line));
      if (!shouldContinue()) return 'stop';
      const chosen = grounds.find((g) => g.name === pick);
      if (chosen) activeIntent.huntingGround = { name: chosen.name, x: chosen.x, y: chosen.y };
      if (chosen) r.keptGround = { name: chosen.name, x: chosen.x, y: chosen.y };
      if (chosen) groundAnswers.set(groundKey, chosen.name);
    }
    if (!activeIntent.huntingGround && grounds[0]) {
      activeIntent.huntingGround = {
        name: grounds[0].name,
        x: grounds[0].x,
        y: grounds[0].y
      };
    }
  }
  const hg = activeIntent.huntingGround;
  if (!hg) {
    activeIntent.remainingActions = 0;
  } else {
    const selfPos = perception.self.position;
    const dist = chebyshevDistance(selfPos, { x: hg.x, y: hg.y, z: selfPos.z, direction: 0 });
    if (dist > 16 && hg.sweepPoints === undefined) {
      emoteAction('L2', `traveling to ${hg.name}`);
      const status = await travelToward(activeIntent, { x: hg.x, y: hg.y }, hg.name, 14, true);
      if (status === 'blocked') activeIntent.remainingActions = 0;
    } else {
      if (hg.sweepPoints === undefined) {
        const facet = session.world.map ?? 1;
        const dyn = dynamicWorldItems();
        const offsets: [number, number][] = [
          [0, 0],
          [-14, 14],
          [14, 14],
          [-14, -14],
          [14, -14],
          [0, 18],
          [0, -16]
        ];
        const points: { x: number; y: number }[] = [];
        for (const [dx, dy] of offsets) {
          if (points.length >= 3) break;
          const cx = hg.x + dx;
          const cy = hg.y + dy;
          if (chebyshevDistance(selfPos, { x: cx, y: cy, z: selfPos.z, direction: 0 }) <= 5) continue;
          if (worldMap) {
            const st = worldMap.stepTarget(facet, selfPos.z, cx, cy, dyn);
            if (!st.passable) continue;
            const testPath = worldMap.findPath(
              facet,
              selfPos,
              { x: cx, y: cy },
              {
                stopDistance: 5,
                maxExpanded: 2000,
                dynamicItems: dyn
              }
            );
            const end = testPath[testPath.length - 1];
            if (!end || chebyshevDistance({ ...end, direction: 0 }, { x: cx, y: cy, z: end.z, direction: 0 }) > 5) {
              continue;
            }
          }
          points.push({ x: cx, y: cy });
        }
        points.sort(
          (a, b) =>
            chebyshevDistance(selfPos, { x: a.x, y: a.y, z: selfPos.z, direction: 0 }) -
            chebyshevDistance(selfPos, { x: b.x, y: b.y, z: selfPos.z, direction: 0 })
        );
        hg.sweepPoints = points;
      }

      const nextPoint = hg.sweepPoints[0];
      if (nextPoint) {
        const ptDist = chebyshevDistance(selfPos, {
          x: nextPoint.x,
          y: nextPoint.y,
          z: selfPos.z,
          direction: 0
        });
        if (ptDist <= 5) {
          hg.sweepPoints.shift();
        } else {
          emoteAction('L2', `sweeping ${hg.name}`);
          const status = await runTowardGoal(activeIntent, {
            x: nextPoint.x,
            y: nextPoint.y,
            label: `sweeping ${hg.name} (${nextPoint.x},${nextPoint.y})`,
            stopDistance: 5,
            allowBuildings: true,
            interruptOnTarget: true
          });
          if (status === 'arrived' || status === 'blocked') {
            hg.sweepPoints.shift();
            activeIntent.path = [];
            activeIntent.stuckCount = 0;
          }
        }
      } else {
        const hasUnnamed = perception.nearbyMobiles.some((m) => !m.name);
        if (hasUnnamed) {
          requestMissingNames();
          await sleepAbortable(700, signal, session.signal);
          const refreshed = currentPerception();
          if (refreshed.beatableTargets.some((m) => !unreachableSerials.has(m.serial))) {
            return;
          }
        }
        logger.agent(`[WAY    ] Swept ${hg.name} with no beatable monsters found; recording empty belief (3m TTL)`);
        recordHuntingGroundOutcome(hg.name, 'empty');
        store.upsertBelief({
          characterId,
          shardKey,
          kind: 'hunting_ground_empty',
          key: hg.name,
          value: { checkedAt: new Date().toISOString() },
          confidence: 0.9,
          ttlMs: 180_000
        });
        activeIntent.huntingGround = undefined;
        r.keptGround = null;
        activeIntent.remainingActions = 0;
      }
    }
  }
}

/** A hunting ground as the character knows it: where, how far, what lives there and how its hunts went. */
export function groundFacts(g: {
  where: string;
  way: string;
  creatures: readonly string[];
  kills: number;
  emptyVisits: number;
  recentlyEmpty: boolean;
}) {
  const history =
    g.kills === 0 && g.emptyVisits === 0
      ? 'not hunted there yet'
      : `${g.recentlyEmpty ? 'empty when last visited; ' : ''}${g.kills} kills and ${g.emptyVisits} empty visits there in all`;
  return [g.where, g.way, g.creatures.join(', '), history];
}

/**
 * The hunting ground to go to: every one there is a way to meets the best so far, nearest first, each
 * pair asked both ways round, and the better stays. Each is asked of as "the first ground" or "the second", its name among its
 * facts: the weak model favours some names (Moonglow) over what is said of them. Its name, or null.
 */
export async function pickGround(
  provider: DecisionProvider,
  character: JsonValue,
  candidates: readonly { name: string; facts: string[] }[],
  log: (line: string) => void
): Promise<string | null> {
  let best = candidates[0];
  if (!best) return null;
  for (const next of candidates.slice(1)) {
    const ask = async (x: typeof next, y: typeof next) =>
      (
        await provider.decide({
          state: {
            layer: 'way',
            intent: 'hunt_monster',
            character,
            'the first ground': [x.name, ...x.facts],
            'the second ground': [y.name, ...y.facts]
          },
          questions: {
            q: noul('Should the character hunt at the first ground rather than at the second?', {
              true: 'Yes: the first ground',
              false: 'No: the second ground'
            })
          }
        })
      ).answers.q.noul;
    const p = ((await ask(next, best)) + 1 - (await ask(best, next))) / 2;
    log(`[WAY    ] Hunting ground: ${next.name} over ${best.name} ${Math.round(p * 100)}%`);
    if (p > 0.5) best = next;
  }
  return best.name;
}

/**
 * The grounds weighed: those within the nearest reach, as a player weighs those it could go to now
 * (farther ones come into reach as it travels), and those it hunts at wherever they are; none found
 * empty lately, with nothing to hunt until its spawns are back.
 */
export function groundsToWeigh<T extends { name: string; recentlyEmpty: boolean; kills: number }>(
  grounds: readonly T[],
  nearest: number,
  kept: string | undefined
): T[] {
  return grounds.filter((g) => !g.recentlyEmpty).filter((g, i) => i < nearest || g.name === kept || g.kills > 0);
}
