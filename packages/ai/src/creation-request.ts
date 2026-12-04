import { skillId } from '@gemwright/common/game/skills';
import { createCharacter } from '@gemwright/network/packets';
import type { CharacterRequest } from '@gemwright/network/session';

import { appearanceOf } from './appearance';
import { shardProfile } from './shard-profile';
import type { Resident, ResidentAccess } from './store';
import { weightedPick } from './world';

// A new resident's first login creates its character from its template; a bound one logs in.
export function creationRequest(store: ResidentAccess, resident: Resident, enabled: boolean): CharacterRequest {
  if (!enabled || resident.binding) return { slot: 0 };
  const template = store.template(resident.templateId, resident.creationVersion);
  if (!template) throw new Error('Resident creation template is missing');
  if (template.creation.equipment.length)
    throw new Error('Custom starting equipment cannot be provisioned through this ordinary creation profile');
  const name = resident.proposedName;
  const skills = Object.entries(template.creation.skills).map(([skill, value]) => {
    const id = skillId(skill);
    return { id, value };
  });
  // A stable weighted pick per resident: its own start, not the whole template's.
  const city = weightedPick(template.creation.cities ?? {}, resident.id);
  if (!city) throw new Error(`Template ${template.id} names no starting city`);
  const create = {
    name,
    city,
    skills,
    appearance: appearanceOf(resident.id, shardProfile().races)
  };
  createCharacter({ ...create, city: 0, slot: 0 });
  return { slot: 0, create };
}
