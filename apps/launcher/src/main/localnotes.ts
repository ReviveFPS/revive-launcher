import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';

/** The port R2Revive's ui/revive_release_notes.nut asks when the game runs with -allowlocalhttp. */
export const LOCAL_NOTES_PORT = 37015;

/**
 * Testing aid (development runs only, REVIVE_LOCAL_NOTES in main.ts): serves a release-notes.json from this PC to the
 * game, so notes can be seen in the game before they are published. The file is read again for every request. Only this
 * PC can reach it.
 */
export function serveLocalNotes(file: string, port = LOCAL_NOTES_PORT): Server {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/release-notes.json') {
      response.writeHead(404).end();
      return;
    }
    readFile(file).then(
      (body) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(body),
      (error: Error) => {
        console.error(`Local release notes: ${error.message}`);
        response.writeHead(500).end();
      },
    );
  });
  server.on('error', (error) => console.error(`Local release notes: ${error.message}`));
  server.listen(port, '127.0.0.1');
  return server;
}
