import { describe, expect, it } from 'vitest';
import { GATEWAYS, setCfgLine } from './cfg.mjs';

describe('setCfgLine', () => {
  it('replaces every line that sets the convar and keeps CRLF', () => {
    const text =
      'foo 1\r\nns_masterserver_hostname "https://northstar.tf"\r\nbar 2\r\n  ns_masterserver_hostname "x"\r\n';
    expect(setCfgLine(text, 'ns_masterserver_hostname', `ns_masterserver_hostname "${GATEWAYS.prod}"`)).toBe(
      'foo 1\r\nbar 2\r\nns_masterserver_hostname "https://gateway.revivefps.com" // Revive launcher\r\n',
    );
  });

  it('does not touch convars that only share a prefix', () => {
    const text = 'ns_report_server_to_masterserver_x 1\nns_report_server_to_masterserver 1\n';
    expect(setCfgLine(text, 'ns_report_server_to_masterserver', 'ns_report_server_to_masterserver 0')).toBe(
      'ns_report_server_to_masterserver_x 1\nns_report_server_to_masterserver 0 // Revive launcher\n',
    );
  });

  it('appends to a file without the convar', () => {
    expect(setCfgLine('a 1\n', 'b', 'b 2')).toBe('a 1\nb 2 // Revive launcher\n');
  });
});
