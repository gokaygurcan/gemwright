import { moongateList } from '@gemwright/common/game/rules';
import type { JournalEntry } from '@gemwright/network';
import { Notoriety } from '@gemwright/network/opcodes';

import { choice, type DecisionProvider } from './ai/types';
import { HUNTING_GROUNDS, KNOWN_BANKS, WORLD_CATALOG } from './knowledge';

/** UO 0xAD / 0xAE MessageType.Whisper. */
export const WHISPER_SPEECH_TYPE = 0x08;

export type AdminCommand =
  | { kind: 'stop'; fromSerial: number }
  | { kind: 'status'; fromSerial: number }
  | { kind: 'continue'; fromSerial: number }
  | { kind: 'do'; instruction: string; fromSerial: number };

export interface NamedPlace {
  name: string;
  x: number;
  y: number;
}

export type AdminDirective =
  | { kind: 'travel'; place: NamedPlace; instruction: string }
  | { kind: 'hunt'; place?: NamedPlace; instruction: string }
  | { kind: 'bank'; place?: NamedPlace; instruction: string }
  | { kind: 'loot'; instruction: string }
  | { kind: 'stay_safe'; instruction: string };

const COMMAND_PATTERN = /^\s*gemwright::(stop|status|start|continue|do\s+.+?)\s*$/i;

function unwrapQuotes(text: string): string {
  const trimmed = text.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Parses a whispered `gemwright::{command}` journal entry from an invulnerable staff member.
 * Returns null for non-whisper speech, non-staff speakers, or unrecognized text.
 */
export function parseAdminCommand(
  entry: Pick<JournalEntry, 'serial' | 'text' | 'type'>,
  speakerNotoriety: number | undefined
): AdminCommand | null {
  if (speakerNotoriety !== Notoriety.invulnerable) return null;
  if (entry.type === undefined || (entry.type & 0x3f) !== WHISPER_SPEECH_TYPE) return null;
  const match = COMMAND_PATTERN.exec(entry.text ?? '');
  if (!match?.[1]) return null;

  const body = match[1].trim();
  const lower = body.toLowerCase();
  if (lower === 'stop') return { kind: 'stop', fromSerial: entry.serial };
  if (lower === 'status') return { kind: 'status', fromSerial: entry.serial };
  if (lower === 'start' || lower === 'continue') return { kind: 'continue', fromSerial: entry.serial };
  if (lower.startsWith('do ')) {
    const instruction = unwrapQuotes(body.slice(3));
    if (!instruction) return null;
    return { kind: 'do', instruction, fromSerial: entry.serial };
  }
  return null;
}

function allCatalogPlaces(): NamedPlace[] {
  const places: NamedPlace[] = [];
  for (const hg of HUNTING_GROUNDS) {
    places.push({ name: hg.name, x: hg.x, y: hg.y });
  }
  for (const bank of KNOWN_BANKS) {
    places.push({ name: bank.name, x: bank.x, y: bank.y });
  }
  for (const dungeon of WORLD_CATALOG.dungeons) {
    places.push({ name: dungeon.name, x: dungeon.x, y: dungeon.y });
  }
  for (const shrine of WORLD_CATALOG.shrines) {
    places.push({ name: shrine.name, x: shrine.x, y: shrine.y });
  }
  for (const [key, gate] of Object.entries(moongateList)) {
    places.push({ name: `${key} moongate`, x: gate.x, y: gate.y });
  }
  for (const city of WORLD_CATALOG.cities) {
    const anchor = city.banks[0] ?? city.healer;
    if (anchor) {
      places.push({ name: city.name, x: anchor.x, y: anchor.y });
    }
  }
  return places;
}

const CATALOG_PLACES = allCatalogPlaces();

/** Finds the most specific known Trammel place (or explicit `x,y` coords) referenced in `text`. */
export function findCatalogPlace(text: string): NamedPlace | null {
  const coordMatch = /\b(\d{3,4})\s*,\s*(\d{3,4})\b/.exec(text);
  if (coordMatch?.[1] && coordMatch[2]) {
    const x = Number(coordMatch[1]);
    const y = Number(coordMatch[2]);
    return { name: `(${x},${y})`, x, y };
  }

  const lower = text.toLowerCase();
  let best: NamedPlace | null = null;
  let bestLen = 0;
  for (const place of CATALOG_PLACES) {
    const candidate = place.name.toLowerCase();
    if (candidate.length > bestLen && lower.includes(candidate)) {
      best = place;
      bestLen = candidate.length;
    }
  }
  return best;
}

/** Resolves a free-form `gemwright::do <instruction>` into an executable resident directive. */
export async function resolveAdminDirective(instruction: string, provider?: DecisionProvider): Promise<AdminDirective> {
  const lower = instruction.toLowerCase();
  const place = findCatalogPlace(instruction);

  if (/\b(bank|deposit)\b/.test(lower)) {
    return { kind: 'bank', place: place ?? undefined, instruction };
  }
  if (/\b(hunt|fight|kill|attack)\b/.test(lower)) {
    return { kind: 'hunt', place: place ?? undefined, instruction };
  }
  if (/\bloot\b/.test(lower)) {
    return { kind: 'loot', instruction };
  }
  if (/\b(rest|heal|flee|retreat|safe)\b/.test(lower)) {
    return { kind: 'stay_safe', instruction };
  }
  if (place) {
    return { kind: 'travel', place, instruction };
  }

  if (provider) {
    try {
      const decision = await provider.decide({
        state: {
          layer: 'admin_directive',
          instruction,
          knownPlaces: WORLD_CATALOG.cities.map((c) => c.name)
        },
        questions: {
          action: choice(`An administrator ordered the resident: "${instruction}". Which action matches best?`, {
            hunt_monster: 'Hunt or fight monsters',
            visit_banker: 'Go to a bank and deposit gold or valuables',
            loot_corpse: 'Loot a nearby corpse',
            stay_safe: 'Retreat to safety and recover health'
          })
        }
      });
      const picked = decision.answers.action.choice;
      if (picked === 'visit_banker') return { kind: 'bank', instruction };
      if (picked === 'loot_corpse') return { kind: 'loot', instruction };
      if (picked === 'stay_safe') return { kind: 'stay_safe', instruction };
    } catch {
      // Fall back to hunt if provider fails.
    }
  }

  return { kind: 'hunt', instruction };
}
