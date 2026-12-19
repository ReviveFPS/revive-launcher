// Display names for the game's internal ids. Ids are what is stored; names are looked up only to show something. An
// id without an entry gets a readable form of the id itself.
import { GAME_WEAPON_NAMES, REVIVE_WEAPON_NAMES } from './weapon-names';

const MAPS: Record<string, string> = {
  mp_angel_city: 'Angel City',
  mp_black_water_canal: 'Black Water Canal',
  mp_colony02: 'Colony',
  mp_complex3: 'Complex',
  mp_crashsite3: 'Crash Site',
  mp_drydock: 'Drydock',
  mp_eden: 'Eden',
  mp_forwardbase_kodai: 'Forwardbase Kodai',
  mp_glitch: 'Glitch',
  mp_grave: 'Boomtown',
  mp_homestead: 'Homestead',
  mp_relic02: 'Relic',
  mp_rise: 'Rise',
  mp_thaw: 'Exoplanet',
  mp_wargames: 'War Games',
};

const MODES: Record<string, string> = {
  aitdm: 'Attrition',
  ttdm: 'Titan Brawl',
  lts: 'Last Titan Standing',
};

function titleCase(id: string): string {
  return id
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** The name shown for a weapon or damage id: the game's own, else Revive's, else the id made readable. */
export function weaponName(id: string): string {
  if (!id) return 'Unknown';
  return (
    GAME_WEAPON_NAMES[id] ??
    REVIVE_WEAPON_NAMES[id] ??
    titleCase(
      id.replace(/^(mp_titanweapon_|mp_weapon_|mp_titanability_|mp_titancore_|mp_ability_|damagedef_)/, ''),
    )
  );
}

/** A titan's weapon, core, ability, stomp or fall: the kill was made from a titan. */
export function isTitanWeapon(id: string): boolean {
  return id.includes('titan');
}

export function mapName(id: string): string {
  return MAPS[id] ?? titleCase(id.replace(/^mp_/, ''));
}

/** Titan Brawl and Last Titan Standing keep each player's damage to titans in the scoreboard's assault score. */
const TITAN_DAMAGE_MODES = new Set(['ttdm', 'lts']);

/** The mode's scoreboard has a titan damage column, so every player's damage to titans is known. */
export function tracksTitanDamage(mode: string): boolean {
  return TITAN_DAMAGE_MODES.has(mode);
}

export function modeName(id: string): string {
  return MODES[id] ?? id.toUpperCase();
}
