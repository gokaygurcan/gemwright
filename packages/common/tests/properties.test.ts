import { expect, test } from 'bun:test';

import { propertyText, SLAYER_OPPOSITION, slayerOf } from '../src/game/properties';

test('every hover line equipment can show is named, the ones of enum values included', () => {
  expect(propertyText(1060403)).toBe('physical damage ~1_val~%');
  expect(propertyText(1072788)).toBe('Weight: ~1_WEIGHT~ stone');
  expect(propertyText(1151489)).toBe('Lesser Magic Item');
  expect(propertyText(1060455)).toBe('~1_skillname~ +~2_val~');
});

test('a slayer line names its family, what it slays by type and body, and what it is weak against', () => {
  const undead = slayerOf(1060479);
  expect(undead).toMatchObject({ name: 'Silver', family: 'undead', wholeFamily: true });
  expect(undead?.creatures.find((c) => c.type === 'Skeleton')?.bodies.length).toBeGreaterThan(0);
  expect(SLAYER_OPPOSITION.undead).toEqual(['humanoid']);
  expect(slayerOf(1072504)).toMatchObject({ text: 'Bear Slayer', family: null });
});
