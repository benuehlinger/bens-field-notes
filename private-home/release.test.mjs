import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepare, unpack } from './release.mjs';

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), 'release-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, '.config/bens-field-notes/private');
  function run(args, env = {}, expected = 0) {
    const result = spawnSync(process.execPath, args, {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin', RUNNER_TEMP: home, ...env },
    });
    assert.equal(result.status, expected);
    return result.stdout + result.stderr;
  }
  return { home, dir, run };
}

test('external HTML only, private files, stable password, fresh sessions', (t) => {
  const { home, dir, run } = sandbox(t);
  const file = join(home, 'example.html');
  const fixture = '<!doctype html><title>private ☀</title>';
  writeFileSync(file, fixture);
  const link = join(home, 'link.html');
  symlinkSync(join(import.meta.dirname, '../README.md'), link);
  for (const path of ['example.html', link, join(import.meta.dirname, 'worker.js')]) {
    run(['local.mjs', 'prepare', path], {}, 1);
  }
  const logs = run(['local.mjs', 'prepare', file]);
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const password = read('password');
  assert.match(password, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!logs.includes(password) && !logs.includes(fixture));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const name of ['password', 'release.json'])
    assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
  const first = unpack(JSON.parse(read('release.json')));
  run(['local.mjs', 'prepare', file]);
  const second = unpack(JSON.parse(read('release.json')));
  assert.ok(password === read('password') && first.passwordDigest === second.passwordDigest);
  assert.ok(first.sessionKey !== second.sessionKey && first.sealed !== second.sealed);
  run(['local.mjs', 'upload'], {}, 1);
});

test('only the manifest commits a complete upload, including on retry', (t) => {
  const { home, dir, run } = sandbox(t);
  const file = join(home, 'example.html');
  writeFileSync(file, '<html>' + randomBytes(120000).toString('base64'));
  run(['local.mjs', 'prepare', file]);
  const parts = JSON.parse(readFileSync(join(dir, 'release.json')));
  writeFileSync(
    join(home, 'gh'),
    `#!/bin/sh
set -eu
[ "$1 $2" = "secret set" ] && [ "$4" = "--repo" ] && [ "$#" = 5 ] || exit 1
[ "$3" != "\${FAIL:-}" ] || exit 1
/bin/cat > "$HOME/$3"
echo "$3" >> "$HOME/order"
`,
    { mode: 0o700 },
  );
  const command = ['local.mjs', 'upload', '--approved'];
  run(command, { PATH: home, FAIL: 'HOME_PART_01' }, 1);
  assert.deepEqual(readFileSync(join(home, 'order'), 'utf8').trim().split('\n'), ['HOME_PART_00']);
  run(command, { PATH: home });
  assert.equal(readFileSync(join(home, 'order'), 'utf8').trim().split('\n').at(-1), 'HOME_MANIFEST');
  for (const [name, value] of Object.entries(parts))
    assert.ok(readFileSync(join(home, name), 'utf8') === value);
});

test('only a complete, consistent release creates a single worker', async (t) => {
  const { home, run } = sandbox(t);
  const html = '<html>synthetic ' + randomBytes(120000).toString('base64') + '</html>';
  const password = randomBytes(32).toString('base64url');
  const parts = prepare(Buffer.from(html), password);
  const other = prepare(Buffer.from(html), password);
  for (const env of [
    {},
    { ...parts, HOME_PART_01: '' },
    { ...parts, HOME_PART_00: other.HOME_PART_00 },
    { ...parts, HOME_MANIFEST: 'invalid' },
  ]) {
    const log = run(['assemble.mjs'], env, 1);
    assert.ok(!log.includes(parts.HOME_PART_00));
  }
  run(['assemble.mjs'], parts);
  run(['assemble.mjs'], parts, 1);
  const pages = join(home, 'pages');
  assert.deepEqual(readdirSync(pages), ['_worker.js']);
  const source = readFileSync(join(pages, '_worker.js'), 'utf8');
  assert.ok(!source.includes(password) && !source.includes('synthetic') && !source.includes('payload.js'));
  const { default: worker } = await import(join(pages, '_worker.js'));
  const origin = 'https://example.org';
  const login = await worker.fetch(
    new Request(origin + '/login', {
      method: 'POST',
      headers: { origin },
      body: new URLSearchParams({ password }),
    }),
  );
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = await worker.fetch(new Request(origin, { headers: { cookie } }));
  assert.ok((await page.text()) === html);
});

test('input and secret size limits', () => {
  const bytes = (size) => Buffer.from('<html>' + randomBytes(size).toString('base64'));
  assert.throws(() => prepare(Buffer.from([255]), 'sample'));
  assert.throws(() => prepare(Buffer.from('plain text'), 'sample'));
  assert.throws(() => prepare(bytes(720000), 'sample'));
  const parts = prepare(bytes(708000), 'sample');
  assert.equal(Object.keys(parts).length, 29);
  for (const value of Object.values(parts)) assert.ok(value.length <= 35000);
  unpack(parts);
});

test('deployment output discloses only a confirmed unique hostname', () => {
  const host = 'abcd1234.bens-field-notes.pages.dev';
  const success = '✨ Deployment complete! Take a peek over at https://' + host;
  for (const input of [success, success + '.example.com', success + '\n' + success, 'https://' + host]) {
    const result = spawnSync(process.execPath, ['hostname.mjs'], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      input: 'sensitive\n' + input + '\n',
    });
    assert.equal(result.status, input === success ? 0 : 1);
    assert.equal(result.stdout, input === success ? host + '\n' : '');
    assert.ok(!result.stderr.includes('sensitive'));
  }
});
