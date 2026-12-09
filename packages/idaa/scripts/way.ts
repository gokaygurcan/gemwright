// Builds the Trammel way graph (src/way-build.ts) from the client map files and
// catalogs/teleporters.json into data/, named by a hash of every input. The agent builds the same
// file on its first start when it is missing. Usage: bun run generate:way [client files directory]
import { existsSync } from 'node:fs';

import { loadTeleporters, useWayGraph, wayGraphFile } from '../src/way';
import { DEFAULT_FILES_DIR, WorldMap } from '../src/world-map';

const map = WorldMap.load(process.argv[2] ?? DEFAULT_FILES_DIR);
if (!map) throw new Error(`No client map files (tiledata.mul) in ${process.argv[2] ?? DEFAULT_FILES_DIR}`);
const teleporters = loadTeleporters();
const file = wayGraphFile(map.directory, teleporters);
if (existsSync(file)) {
  console.log(`Way graph is up to date: ${file}`);
} else {
  const started = Date.now();
  const data = useWayGraph(map, teleporters, undefined, (done, total) => {
    if (done % 2048 === 0 || done === total) process.stdout.write(`\r${done}/${total} cells`);
  });
  console.log(
    `\nWrote ${file}: ${data.cellBase.at(-1)} areas, ${data.crossings.length} crossings in ${Math.round((Date.now() - started) / 1000)}s`
  );
}
