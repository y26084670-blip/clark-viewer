import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from 'node:child_process';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { buildProtocolScene } from './build-protocol-scene.mjs';

const startedAt = performance.now();
const root = fileURLToPath(new URL('../', import.meta.url));
const label = process.env.npm_lifecycle_event || 'build';

try {
  await buildProtocolScene();
  const result = spawnSync(process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', ...process.argv.slice(2)],
    { cwd: root, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? (result.signal ? 128 + (constants.signals[result.signal] || 1) : 1);
  if (!process.exitCode) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const base = process.argv.find(arg => arg.startsWith('--base='))?.slice(7) || '/';
    writeFileSync(new URL('../dist/clark-gui.json', import.meta.url),
      JSON.stringify({ component: 'viewer', version, base }) + '\n');
  }
} finally {
  console.log(`Время сборки [${label}]: ${((performance.now() - startedAt) / 60000).toFixed(2)} мин.`);
}
