/** What a change does to hit points. Only numbers: nothing else follows from them. */
import type { Hp, HpAction } from './protocol.ts';

/**
 * The hit points after a change, and the part of the damage that temporary points took. Null for a
 * token without hit points, which only `max` gives it. `half` counts for damage only.
 */
export function changeHp(
  hp: Hp | null, what: HpAction, amount: number, half: boolean,
): { hp: Hp; fromTemp: number } | null {
  if (!hp) return what === 'max' ? { hp: { now: amount, max: amount, temp: 0 }, fromTemp: 0 } : null;
  const { now, max, temp } = hp;
  switch (what) {
    case 'damage': {
      const damage = half ? Math.floor(amount / 2) : amount;
      const fromTemp = Math.min(temp, damage);
      return { hp: { now: Math.max(0, now - (damage - fromTemp)), max, temp: temp - fromTemp }, fromTemp };
    }
    case 'heal': return { hp: { now: Math.min(max, now + amount), max, temp }, fromTemp: 0 };
    case 'temp': return { hp: { now, max, temp: amount }, fromTemp: 0 };
    case 'max': return { hp: { now: Math.min(now, amount), max: amount, temp }, fromTemp: 0 };
  }
}

/** At half the maximum or fewer, 0 too. */
export function isBloodied(hp: Hp | null): boolean {
  return hp !== null && hp.now * 2 <= hp.max;
}
