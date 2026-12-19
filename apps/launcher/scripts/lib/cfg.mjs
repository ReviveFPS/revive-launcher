// Editing Northstar .cfg files the way a test client is set up.

/**
 * Removes every line that sets `name` and appends `line`, keeping the file's line endings.
 * @param {string} text
 * @param {string} name
 * @param {string} line
 */
export function setCfgLine(text, name, line) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const pattern = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  const lines = text.split(/\r?\n/).filter((l) => !pattern.test(l));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  lines.push(`${line} // Revive launcher`);
  return lines.join(eol) + eol;
}

/** The gateway each environment name means. Never taken from outside: the gateway receives the player's EA token. */
export const GATEWAYS = /** @type {const} */ ({
  prod: 'https://gateway.revivefps.com',
  local: 'http://127.0.0.1:8080',
});
