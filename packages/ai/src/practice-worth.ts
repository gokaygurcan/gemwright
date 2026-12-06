import type { Mind } from './mind';
import type { Option } from './options';

// What a practice is worth to it: what its own tries brought (skill in a skill it grows, against
// what they used up and the time they took); untried, worth trying as far as it is curious. Nothing
// about the server's rates is known (v3.md). What leads to it (fetching the material, learning the
// spell, getting the mana back) is worth what it leads to.
export function practiceWorth(mind: Mind, skill: string, seconds: number) {
  const key = `practise ${skill}`;
  const known = mind.knows(key) ? mind.appraise(key) : undefined;
  return known ? { value: known.value, seconds: known.seconds } : { value: mind.temper.curiosity, seconds };
}

// Short of mana for what it practises: it meditates, then rests while meditating (meditation brings
// mana back far faster than waiting), worth what the practice it waits for is worth.
export function meditation(mind: Mind, skill: string): Option {
  return {
    key: `recover mana for ${skill}`,
    value: practiceWorth(mind, skill, 3).value,
    seconds: 8,
    steps: [
      { verb: 'practice', skill: 'Meditation', delay: 5000 },
      { verb: 'rest', seconds: 3 }
    ]
  };
}
