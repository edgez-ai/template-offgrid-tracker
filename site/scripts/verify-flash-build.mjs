import { readdir, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = new URL('../out/', import.meta.url);
await access(new URL('flash/index.html', root));
let scripts = 0;
async function inspect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await inspect(file);
    else if (entry.name.endsWith('.js')) {
      scripts++;
      const source = await readFile(file, 'utf8');
      if (/\bimport\(\s*["'`]\.\/targets\/stub_flasher\/[^"'`]+\.json/.test(source)) throw new Error(`Unbundled esptool JSON import: ${file}`);
    }
  }
}
await inspect(fileURLToPath(new URL('_next/static/chunks/', root)));
if (!scripts) throw new Error('No production JavaScript found.');
console.log(`Verified authenticated /flash export and bundled esptool assets (${scripts} scripts).`);
