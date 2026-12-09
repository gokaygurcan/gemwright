// How a character grows: the stats and skills its build aims for, set as the arrows on its status
// and skills windows (ServUO StatLockType and SkillLock: Up 0, Down 1, Locked 2). A stat or skill
// below its aim rises, one above it falls, one at it is locked; skills outside the build fall to
// nothing and are locked there. The shard's total skill cap is shared: when it is reached and a
// build skill can still pass its present cap (a power scroll), the build's give-way skill falls.
const UP = 0;
const DOWN = 1;
const LOCKED = 2;

export interface Build {
  /** Strength, dexterity, intelligence before any modifier. */
  stats: readonly [number, number, number];
  /** Skill id (ServUO SkillName) and the base it aims for. */
  skills: readonly { id: number; aim: number }[];
  /** The skill that falls when the cap is reached and another may still rise. */
  givesWay?: number;
}

// ServUO SkillName ids.
const ANATOMY = 1;
const PARRY = 5;
const HEALING = 17;
const MAGIC_RESIST = 26;
const TACTICS = 27;
const SWORDS = 40;
const CHIVALRY = 51;

// Pure Paladin: 120 each of swords, tactics, anatomy, parrying and healing, and 120 shared between
// chivalry and resisting spells: 100 each until a skill can pass 100, then resisting spells gives way.
export const PURE_PALADIN: Build = {
  stats: [100, 100, 25],
  skills: [
    { id: SWORDS, aim: 120 },
    { id: TACTICS, aim: 120 },
    { id: ANATOMY, aim: 120 },
    { id: PARRY, aim: 120 },
    { id: HEALING, aim: 120 },
    { id: CHIVALRY, aim: 120 },
    { id: MAGIC_RESIST, aim: 100 }
  ],
  givesWay: MAGIC_RESIST
};

export const BUILDS: Readonly<Record<string, Build>> = { warrior: PURE_PALADIN };

const toward = (value: number, aim: number) => (value < aim ? UP : value > aim ? DOWN : LOCKED);

/** Each stat's lock: toward its aim. */
export const statLocks = (current: readonly number[], aims: readonly number[]) =>
  current.map((value, i) => toward(value, aims[i] ?? value));

/** Each skill's lock for a build, given each skill's base and present cap and the shard's total cap. */
export function skillLocks(
  skills: ReadonlyMap<number, { base: number; cap: number }>,
  build: Build,
  totalCap: number
): Map<number, number> {
  const aims = new Map(build.skills.map((s) => [s.id, s.aim]));
  const aimOf = (id: number, cap: number) => Math.min(aims.get(id) ?? 0, cap);
  const total = [...skills.values()].reduce((sum, s) => sum + s.base, 0);
  const full = total >= totalCap - 0.05;
  const another = [...skills].some(([id, s]) => id !== build.givesWay && aims.has(id) && s.base < aimOf(id, s.cap));
  const locks = new Map<number, number>();
  for (const [id, s] of skills) {
    if (id === build.givesWay && full && another) locks.set(id, DOWN);
    else if (aims.has(id)) locks.set(id, s.base < aimOf(id, s.cap) ? UP : LOCKED);
    else locks.set(id, s.base > 0 ? DOWN : LOCKED);
  }
  return locks;
}

// ServUO Skills.Cap: 700 skill points in all.
const TOTAL_SKILL_CAP = 700;

interface LockSession {
  world: {
    status: { strength: number; dexterity: number; intelligence: number } | null;
    statLocks: number[] | null;
    skills: ReadonlyMap<number, { base: number; lock: number; cap: number }>;
  };
  setLock: (kind: 'stat' | 'skill', index: number, lock: number) => void;
}

/**
 * Sets the arrows toward the build, as a player does on its status and skills windows: a lock is
 * sent only where it differs from what the shard shows and was not already sent (`sent`).
 */
export function keepLocks(session: LockSession, build: Build, sent: Map<string, number>) {
  const { status, statLocks: shown, skills } = session.world;
  const set = (kind: 'stat' | 'skill', index: number, lock: number, now: number | undefined) => {
    const key = `${kind} ${index}`;
    if (now === lock || sent.get(key) === lock) return;
    sent.set(key, lock);
    session.setLock(kind, index, lock);
  };
  if (status && shown)
    statLocks([status.strength, status.dexterity, status.intelligence], build.stats).forEach((lock, i) => {
      set('stat', i, lock, shown[i]);
    });
  for (const [id, lock] of skillLocks(skills, build, TOTAL_SKILL_CAP)) set('skill', id, lock, skills.get(id)?.lock);
}

/** The build a trade aims for: its first word (warrior/swordsman: warrior). */
export const buildFor = (trade: string | null | undefined) => BUILDS[(trade ?? '').split('/')[0] ?? ''] ?? null;
