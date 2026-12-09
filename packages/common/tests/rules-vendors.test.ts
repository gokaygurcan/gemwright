import { expect, test } from 'bun:test';

import { buys, sells, teaches } from '../src/game/rules';

// ServUO MondainQuester: IsActiveVendor is false and InitSBInfo empty, so a quest giver (New Haven's
// George Hephaestus, the blacksmith instructor) neither buys nor sells, whatever lists its kind names.
test('a quest giver neither buys nor sells, while a vendor of its trade does', () => {
  expect(buys('GeorgeHephaestus')).toEqual([]);
  expect(sells('GeorgeHephaestus')).toEqual([]);
  expect(buys('Blacksmith').some((offer) => offer.type === 'IronIngot')).toBe(true);
});

// ServUO Blacksmith/Weaponsmith InitSBInfo: the Samurai Empire lists only `if (IsTokunoVendor)`, the
// gargoyle lists only on Ter Mur; a Britannian vendor buys neither.
test('a Britannian vendor buys only the lists of its own lands', () => {
  expect(buys('Blacksmith').some((offer) => offer.type === 'GlassSword')).toBe(false);
  expect(buys('Weaponsmith').some((offer) => offer.type === 'NoDachi')).toBe(false);
  expect(buys('Weaponsmith').some((offer) => offer.type === 'Longsword')).toBe(true);
});

// ServUO BaseHealer SetSkill(Healing, 75.0, 97.5), Healer SetSkill(Swords, 80.0, 100.0); a vendor
// teaches a skill it has at 60.0 or more, up to a third of it, at most 42.0 (BaseCreature).
test('what a vendor kind teaches: its skills, up to a third of them', () => {
  const healer = teaches('Healer');
  expect(healer.find((t) => t.skill === 'Healing')).toEqual({ skill: 'Healing', upTo: [25, 32.5] });
  expect(healer.find((t) => t.skill === 'Swords')).toEqual({ skill: 'Swords', upTo: [26.7, 33.3] });
  expect(teaches('Mongbat')).toEqual([]);
  // Live 2026-12-08: Brice the healer offered no lesson in resisting spells: Healer.CheckTeach
  // teaches only forensics, healing, spirit speak and swords, whatever else it knows.
  expect(healer.map((t) => t.skill).sort()).toEqual(['Forensics', 'Healing', 'SpiritSpeak', 'Swords']);
});
