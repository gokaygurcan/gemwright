/** Carried weight against what the character can carry, from its status. */
export interface Load {
  weight?: number | null;
  maxWeight?: number | null;
}

// ServUO WeightOverloading: four stones over cost nothing; past that every step costs stamina
// (5 walking, 10 running, more the heavier), and only at no stamina is a step refused (500109).
const ALLOWANCE = 4;

export const overloaded = (load: Load | null | undefined) =>
  typeof load?.weight === 'number' && typeof load.maxWeight === 'number' && load.weight > load.maxWeight + ALLOWANCE;

/** Whether `amount` of something weighing `each` stones keeps the character from being overloaded. */
export const fitsLoad = (load: Load | null | undefined, each: number | null, amount = 1) =>
  each === null ||
  typeof load?.weight !== 'number' ||
  typeof load.maxWeight !== 'number' ||
  load.weight + each * amount <= load.maxWeight + ALLOWANCE;

/** Stamina one step costs while overloaded (ServUO GetStamLoss); 0 when not overloaded. */
export const stepStamina = (load: Load | null | undefined, running: boolean) => {
  if (!overloaded(load) || typeof load?.weight !== 'number' || typeof load.maxWeight !== 'number') return 0;
  const loss = 5 + Math.floor((load.weight - load.maxWeight - ALLOWANCE) / 25);
  return running ? loss * 2 : loss;
};
