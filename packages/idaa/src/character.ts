import { randomInt } from 'node:crypto';

import type { Appearance, CharacterRequest, CharacterRoster, City } from '@gemwright/network';

import { choice, type DecisionProvider, type DecisionQuestions, type JsonValue } from './ai/types';

export interface SubTemplate {
  id: string;
  label: string;
  description: string;
  skills: { id: number; value: number }[];
}

export interface CharacterTemplate {
  id: string;
  label: string;
  description: string;
  subTemplates: readonly SubTemplate[];
}

export interface AppearancePreset {
  id: string;
  description: string;
  appearance: Appearance;
}

export const DEFAULT_ALLOWED_CITIES = ['Britain', 'Minoc', 'New Haven'] as const;

export const DEFAULT_TEMPLATES: readonly CharacterTemplate[] = [
  {
    id: 'warrior',
    label: 'Warrior',
    description: 'Combat-focused fighter using melee or ranged weapons',
    subTemplates: [
      {
        id: 'swordsman',
        label: 'Swordsman',
        description: 'Swordsmanship (50) + Tactics (50)',
        skills: [
          { id: 40, value: 50 },
          { id: 27, value: 50 }
        ]
      },
      {
        id: 'fencer',
        label: 'Fencer',
        description: 'Fencing (50) + Tactics (50)',
        skills: [
          { id: 42, value: 50 },
          { id: 27, value: 50 }
        ]
      },
      {
        id: 'macer',
        label: 'Macer',
        description: 'Mace Fighting (50) + Tactics (50)',
        skills: [
          { id: 41, value: 50 },
          { id: 27, value: 50 }
        ]
      },
      {
        id: 'archer',
        label: 'Archer',
        description: 'Archery (50) + Tactics (50)',
        skills: [
          { id: 31, value: 50 },
          { id: 27, value: 50 }
        ]
      }
    ]
  },
  {
    id: 'mage',
    label: 'Mage',
    description: 'Spellcaster specializing in arcane or dark magic',
    subTemplates: [
      {
        id: 'battle_mage',
        label: 'Battle Mage',
        description: 'Magery (50) + Meditation (50)',
        skills: [
          { id: 25, value: 50 },
          { id: 46, value: 50 }
        ]
      },
      {
        id: 'scribe_mage',
        label: 'Scribe Mage',
        description: 'Magery (50) + Inscription (50)',
        skills: [
          { id: 25, value: 50 },
          { id: 23, value: 50 }
        ]
      },
      {
        id: 'necromancer',
        label: 'Necromancer',
        description: 'Necromancy (50) + Spirit Speak (50)',
        skills: [
          { id: 49, value: 50 },
          { id: 32, value: 50 }
        ]
      }
    ]
  },
  {
    id: 'crafter',
    label: 'Crafter',
    description: 'Resource gatherer and artisan',
    subTemplates: [
      {
        id: 'miner',
        label: 'Miner',
        description: 'Mining (50) + Blacksmithy (50)',
        skills: [
          { id: 45, value: 50 },
          { id: 7, value: 50 }
        ]
      },
      {
        id: 'blacksmith',
        label: 'Blacksmith',
        description: 'Blacksmithy (50) + Tinkering (50)',
        skills: [
          { id: 7, value: 50 },
          { id: 37, value: 50 }
        ]
      },
      {
        id: 'carpenter',
        label: 'Carpenter',
        description: 'Carpentry (50) + Lumberjacking (50)',
        skills: [
          { id: 11, value: 50 },
          { id: 44, value: 50 }
        ]
      },
      {
        id: 'tinker',
        label: 'Tinker',
        description: 'Tinkering (50) + Mining (50)',
        skills: [
          { id: 37, value: 50 },
          { id: 45, value: 50 }
        ]
      },
      {
        id: 'tailor',
        label: 'Tailor',
        description: 'Tailoring (50) + Magery (50)',
        skills: [
          { id: 34, value: 50 },
          { id: 25, value: 50 }
        ]
      },
      {
        id: 'scribe',
        label: 'Scribe',
        description: 'Inscription (50) + Magery (50)',
        skills: [
          { id: 23, value: 50 },
          { id: 25, value: 50 }
        ]
      }
    ]
  },
  {
    id: 'tamer',
    label: 'Tamer',
    description: 'Beast handler and creature tamer',
    subTemplates: [
      {
        id: 'animal_tamer',
        label: 'Animal Tamer',
        description: 'Animal Taming (50) + Animal Lore (50)',
        skills: [
          { id: 35, value: 50 },
          { id: 2, value: 50 }
        ]
      }
    ]
  }
];

export const APPEARANCE_PRESETS: readonly AppearancePreset[] = [
  {
    id: 'human_male',
    description: 'Human male traveler',
    appearance: {
      genderRace: 2,
      skinHue: 0x03ea,
      hair: 0x203b,
      hairHue: 0x044e,
      beard: 0x203e,
      beardHue: 0x044e,
      shirtHue: 0x0350,
      pantsHue: 0x0350
    }
  },
  {
    id: 'human_female',
    description: 'Human female traveler',
    appearance: {
      genderRace: 3,
      skinHue: 0x03ea,
      hair: 0x203c,
      hairHue: 0x0455,
      beard: 0,
      beardHue: 0,
      shirtHue: 0x024e,
      pantsHue: 0x0350
    }
  },
  {
    id: 'elf_male',
    description: 'Elven male wanderer',
    appearance: {
      genderRace: 4,
      skinHue: 0x03f6,
      hair: 0x2fbf,
      hairHue: 0x0034,
      beard: 0,
      beardHue: 0,
      shirtHue: 0x027f,
      pantsHue: 0x0350
    }
  },
  {
    id: 'elf_female',
    description: 'Elven female wanderer',
    appearance: {
      genderRace: 5,
      skinHue: 0x03f6,
      hair: 0x2fc2,
      hairHue: 0x0034,
      beard: 0,
      beardHue: 0,
      shirtHue: 0x027f,
      pantsHue: 0x0350
    }
  }
];

const MALE_NAMES = ['Alden', 'Darian', 'Fenn', 'Garen', 'Halen', 'Joren', 'Kael', 'Orin', 'Rowan', 'Tarin'];
const FEMALE_NAMES = ['Bryn', 'Cora', 'Elena', 'Iris', 'Lyra', 'Maren', 'Nora', 'Sera', 'Vesper', 'Wren'];

const SURNAMES = [
  'Ash',
  'Bram',
  'Cole',
  'Cross',
  'Dale',
  'Flint',
  'Frost',
  'Gale',
  'Hale',
  'Hart',
  'Holt',
  'Marsh',
  'Moss',
  'North',
  'Reed',
  'Shaw',
  'Stone',
  'Thorn',
  'Vale',
  'Vance',
  'Ward',
  'Wynn'
];

export function generateCandidateNames(female: boolean, count = 6): string[] {
  const firsts = female ? FEMALE_NAMES : MALE_NAMES;
  const names = new Set<string>();
  while (names.size < count) {
    const first = firsts[randomInt(0, firsts.length)] ?? (female ? 'Cora' : 'Alden');
    const last = SURNAMES[randomInt(0, SURNAMES.length)] ?? 'Vale';
    const full = `${first} ${last}`;
    if (full.length <= 16) names.add(full);
  }
  return [...names];
}

export function filterAllowedCities(offered: City[], allowed: readonly string[] = DEFAULT_ALLOWED_CITIES): City[] {
  const allowedLower = new Set(allowed.map((c) => c.toLowerCase()));
  const matched = offered.filter((city) => allowedLower.has(city.name.toLowerCase()));
  return matched.length > 0 ? matched : offered;
}

export interface CharacterEntryDecision {
  action: 'play' | 'create';
  request: CharacterRequest;
  characterName: string;
  cityName?: string;
  templateId?: string;
  subTemplateId?: string;
  provider: string;
  model: string;
  state: JsonValue;
  decision: unknown;
}

export async function decideCharacterEntry(options: {
  provider: DecisionProvider;
  roster: CharacterRoster;
  shardKey: string;
  accountUsername: string;
  recentExperiences: JsonValue[];
  allowedCities?: readonly string[];
  templates?: readonly CharacterTemplate[];
}): Promise<CharacterEntryDecision> {
  const { provider, roster, shardKey, accountUsername, recentExperiences } = options;
  const existing = roster.characters
    .map((name, slot) => ({ slot, name: name.trim() }))
    .filter((entry) => entry.name.length > 0);
  const emptySlot = roster.characters.findIndex((name) => name.trim().length === 0);

  if (existing.length > 0) {
    const existingState: JsonValue = {
      intent:
        'enter the game world; strongly prefer continuing an existing character to preserve progression and grind',
      shard: shardKey,
      account: accountUsername,
      existingCharacters: existing.map((c) => ({ slot: c.slot, name: c.name })),
      hasEmptySlot: emptySlot >= 0,
      recentExperiences
    };

    if (emptySlot >= 0) {
      const questions: DecisionQuestions = {
        mode: choice(
          'Should the agent continue playing an existing character (strongly preferred to preserve grind and progression) or create a brand new character (only if there is a compelling reason)?',
          {
            play_existing:
              'Continue playing an existing character to preserve skills, gear, and progression (default preference)',
            create_new: 'Create a new character only if recent experiences give a compelling reason to start fresh'
          }
        )
      };
      if (existing.length >= 2) {
        const charCriteria: Record<string, string> = {};
        for (const char of existing) {
          charCriteria[`slot_${char.slot}`] = `${char.name} (slot ${char.slot})`;
        }
        questions.character = choice('If playing an existing character, which one should be selected?', charCriteria);
      }

      const result = await provider.decide({ state: existingState, questions });
      const modeAnswer = result.answers.mode;
      if (modeAnswer?.type === 'choice' && modeAnswer.choice === 'play_existing') {
        const pickedSlotKey = result.answers.character?.type === 'choice' ? result.answers.character.choice : null;
        const picked = existing.find((c) => `slot_${c.slot}` === pickedSlotKey) ?? existing[0];
        if (!picked) throw new Error('Unable to resolve existing character');
        return {
          action: 'play',
          request: { slot: picked.slot },
          characterName: picked.name,
          provider: result.provider,
          model: result.model,
          state: existingState,
          decision: result.answers
        };
      }
    } else {
      if (existing.length === 1) {
        const only = existing[0];
        if (!only) throw new Error('Unable to resolve existing character');
        return {
          action: 'play',
          request: { slot: only.slot },
          characterName: only.name,
          provider: provider.name,
          model: provider.defaultModel,
          state: existingState,
          decision: { mode: 'only_existing_character' }
        };
      }

      const charCriteria: Record<string, string> = {};
      for (const char of existing) {
        charCriteria[`slot_${char.slot}`] = `${char.name} (slot ${char.slot})`;
      }
      const result = await provider.decide({
        state: existingState,
        questions: {
          character: choice('Which existing character should the agent continue playing?', charCriteria)
        }
      });
      const pickedSlotKey = result.answers.character.choice;
      const picked = existing.find((c) => `slot_${c.slot}` === pickedSlotKey) ?? existing[0];
      if (!picked) throw new Error('Unable to resolve existing character');
      return {
        action: 'play',
        request: { slot: picked.slot },
        characterName: picked.name,
        provider: result.provider,
        model: result.model,
        state: existingState,
        decision: result.answers
      };
    }
  }

  if (emptySlot < 0) throw new Error('No empty character slot available for creation');

  const cities = filterAllowedCities(roster.cities, options.allowedCities);
  if (cities.length === 0) throw new Error('Shard offered no starting cities');

  const templates = options.templates ?? DEFAULT_TEMPLATES;

  const templateCriteria: Record<string, string> = {};
  for (const tpl of templates) templateCriteria[tpl.id] = `${tpl.label}: ${tpl.description}`;

  const appearanceCriteria: Record<string, string> = {};
  for (const preset of APPEARANCE_PRESETS) appearanceCriteria[preset.id] = preset.description;

  const questions: DecisionQuestions = {
    template: choice('Which primary archetype template should this new character follow?', templateCriteria),
    appearance: choice('Which race and gender should this new character have?', appearanceCriteria)
  };

  if (cities.length >= 2) {
    const cityCriteria: Record<string, string> = {};
    for (const city of cities) cityCriteria[city.name] = `${city.name} (${city.building || 'starting town'})`;
    questions.city = choice('Which allowed starting city should this character spawn in?', cityCriteria);
  }

  const createState: JsonValue = {
    intent: 'create a viable starting character and enter the world',
    shard: shardKey,
    account: accountUsername,
    slot: emptySlot,
    offeredCities: cities.map((c) => ({ index: c.index, name: c.name, building: c.building })),
    templates: templates.map((t) => ({ id: t.id, label: t.label, description: t.description })),
    recentExperiences
  };

  const result = await provider.decide({ state: createState, questions });

  const templateKey = result.answers.template?.type === 'choice' ? result.answers.template.choice : templates[0]?.id;
  const chosenTemplate = templates.find((t) => t.id === templateKey) ?? templates[0];
  if (!chosenTemplate) throw new Error('Unable to resolve character template');

  let chosenSubTemplate = chosenTemplate.subTemplates[0];
  let subDecisionAnswers: unknown = null;

  if (chosenTemplate.subTemplates.length >= 2) {
    const subCriteria: Record<string, string> = {};
    for (const sub of chosenTemplate.subTemplates) {
      subCriteria[sub.id] = `${sub.label}: ${sub.description}`;
    }
    const subState: JsonValue = {
      intent: `choose a specialization within the "${chosenTemplate.label}" template`,
      shard: shardKey,
      template: chosenTemplate.id,
      subTemplates: chosenTemplate.subTemplates.map((s) => ({
        id: s.id,
        label: s.label,
        description: s.description
      }))
    };
    const subResult = await provider.decide({
      state: subState,
      questions: {
        subTemplate: choice(
          `Which ${chosenTemplate.label} sub-template should this character specialize in?`,
          subCriteria
        )
      }
    });
    const subKey = subResult.answers.subTemplate.choice;
    chosenSubTemplate = chosenTemplate.subTemplates.find((s) => s.id === subKey) ?? chosenTemplate.subTemplates[0];
    subDecisionAnswers = subResult.answers;
  }

  if (!chosenSubTemplate) throw new Error('Unable to resolve character sub-template');

  const appearanceKey =
    result.answers.appearance?.type === 'choice' ? result.answers.appearance.choice : APPEARANCE_PRESETS[0]?.id;
  const chosenAppearance = APPEARANCE_PRESETS.find((a) => a.id === appearanceKey) ?? APPEARANCE_PRESETS[0];

  // The name follows the body chosen: male names for a man, female names for a woman.
  const female = chosenAppearance?.id.includes('female') ?? false;
  const candidateNames = generateCandidateNames(female, 6);
  const nameCriteria: Record<string, string> = {};
  for (const name of candidateNames) nameCriteria[name] = `Full character name "${name}"`;
  const nameResult = await provider.decide({
    state: { ...(createState as Record<string, JsonValue>), appearance: chosenAppearance?.description ?? null },
    questions: {
      name: choice(`Which full name (First Surname) fits this ${female ? 'woman' : 'man'} best?`, nameCriteria)
    }
  });
  const chosenName = nameResult.answers.name.choice || (candidateNames[0] ?? (female ? 'Cora Vale' : 'Alden Vale'));

  const chosenCityName =
    cities.length >= 2 && result.answers.city?.type === 'choice'
      ? result.answers.city.choice
      : (cities[0]?.name ?? 'Britain');

  return {
    action: 'create',
    request: {
      slot: emptySlot,
      create: {
        name: chosenName,
        city: chosenCityName,
        skills: chosenSubTemplate.skills,
        appearance: chosenAppearance?.appearance
      }
    },
    characterName: chosenName,
    cityName: chosenCityName,
    templateId: chosenTemplate.id,
    subTemplateId: chosenSubTemplate.id,
    provider: result.provider,
    model: result.model,
    state: createState,
    decision: subDecisionAnswers ? { ...result.answers, subTemplate: subDecisionAnswers } : result.answers
  };
}
