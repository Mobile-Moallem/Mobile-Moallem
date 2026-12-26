// Fills dist/client/catalog/cantors.json with Claude's cantor labels for uploaded recordings,
// read from the artist tags of the backed-up files in ../live-backup/media/recordings.
// Labels typed by an editor or read at upload time are stored in the database and always win over these.
// Run from application/:  node dev/build-cantor-catalog.mjs
// Edit "cantors" (names and spellings) or "recordings" (one address -> one name) by hand as needed;
// the script keeps hand-written recording entries and only adds new ones.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import '../dist/client/cantor-tags.js';

const { readCantorTag, canonicalCantor } = globalThis.CantorTags;
const catalogFile = new URL('../dist/client/catalog/cantors.json', import.meta.url);
const mediaDir = new URL('../../live-backup/media/recordings/', import.meta.url);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const catalog = JSON.parse(await readFile(catalogFile, 'utf8'));
  let added = 0;
  if (existsSync(mediaDir)) {
    for (const file of (await readdir(mediaDir)).filter(name => /^[a-f0-9-]{36}$/u.test(name)).sort()) {
      const url = '/api/media/recordings/' + file;
      if (catalog.recordings[url]) continue;
      const bytes = await readFile(new URL(file, mediaDir));
      const found = readCantorTag({ head: bytes.subarray(0, 4e6), tail: bytes.subarray(Math.max(0, bytes.length - 1e6)) });
      if (!found) continue;
      catalog.recordings[url] = { cantor: canonicalCantor(found.name, catalog.cantors), note: 'From the uploaded file\u2019s ' + found.from };
      added++;
    }
  }
  catalog.recordings = Object.fromEntries(Object.entries(catalog.recordings).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(catalogFile, JSON.stringify(catalog, null, 2) + '\n');
  console.log('Added ' + added + ' recording labels; ' + Object.keys(catalog.recordings).length + ' in total');
}
