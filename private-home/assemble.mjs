import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unpack } from './release.mjs';

try {
  const payload = unpack(process.env);
  const source = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  const marker = "import { sealed, passwordDigest, sessionKey } from './payload.js'";
  if (!source.startsWith(marker) || source.split(marker).length !== 2) throw Error();
  const worker = source.replace(
    marker,
    () => 'const { sealed, passwordDigest, sessionKey } = ' + JSON.stringify(payload) + ';',
  );
  const output = join(process.env.RUNNER_TEMP, 'pages');
  mkdirSync(output, { mode: 0o700 });
  writeFileSync(join(output, '_worker.js'), worker, { mode: 0o600, flag: 'wx' });
} catch {
  console.error('Assembly failed. Check the release secrets, worker template and staging directory.');
  process.exitCode = 1;
}
