// The chance a team wins, from the score and the time alone. First version: the lead as a random walk, as basketball
// models do. The numbers below are first guesses, not fitted; WIN_CHANCE_MODEL changes whenever they do, so stored
// curves can be told apart and redrawn.
import type { MatchResult, ScorePoint } from './model';

export const WIN_CHANCE_MODEL = 'walk-1';

/** Attrition: the score a team needs, its usual points per minute, and the spread of the lead per root minute. */
const ATTRITION = { limit: 650, usualRate: 55, spread: 22 };

/** The normal distribution's share below z (Abramowitz and Stegun 7.1.26; off by less than 1e-7). */
function phi(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/**
 * The chance `us` wins at each score point, 0 to 1, or null for a mode without a model. The last point is the
 * result itself, except in an incomplete match.
 */
export function winChance(mode: string, score: ScorePoint[], result: MatchResult): number[] | null {
  if (mode !== 'aitdm' || score.length === 0) return null;
  const { usualRate, spread } = ATTRITION;
  const limit = Math.max(ATTRITION.limit, ...score.map((p) => Math.max(p.us, p.them)));
  const chances = score.map((p) => {
    const minutes = Math.max(p.t / 60, 0.25);
    // Each team's rate so far, pulled toward the usual rate by one minute's worth of it.
    const rateUs = (p.us + usualRate) / (minutes + 1);
    const rateThem = (p.them + usualRate) / (minutes + 1);
    // Play left: until the leader reaches the limit at the faster team's rate.
    const left = Math.max((limit - Math.max(p.us, p.them)) / Math.max(rateUs, rateThem, 1), 0.02);
    const z = (p.us - p.them + (rateUs - rateThem) * left) / (spread * Math.sqrt(left));
    return Math.round(phi(z) * 1000) / 1000;
  });
  // An incomplete match has no result, so its last point stays the model's.
  if (result !== 'incomplete')
    chances[chances.length - 1] = result === 'win' ? 1 : result === 'loss' ? 0 : 0.5;
  return chances;
}
