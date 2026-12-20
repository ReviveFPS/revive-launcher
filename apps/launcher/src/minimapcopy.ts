// A process of its own that copies the minimap pictures out of the game's files (main/minimaps): unpacking a map takes
// up to a second or two and several hundred MB, which must not hold up the launcher. Started by main.ts with one job;
// it reports each picture and ends.
import os from 'node:os';
import { copyMinimaps, type CopyJob } from './main/minimaps/copy';

try {
  // Give way to the game and everything else.
  os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // Normal priority then.
}

process.parentPort.once('message', ({ data }: { data: CopyJob }) => {
  void copyMinimaps(data, (map) => process.parentPort.postMessage(map)).finally(() => process.exit(0));
});
