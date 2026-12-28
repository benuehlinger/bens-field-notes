import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assemble, limit, names, seal, signedUrl, validate } from './release.mjs';

test('a complete authenticated release writes only the approved static site', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'static-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'pages');
  const expected = { target: 'production', commit: 'a'.repeat(40) };
  const files = names.map((name) =>
    Buffer.from('<html><h1>' + name + '</h1><iframe sandbox srcdoc="<form></form>"></iframe>'),
  );
  const { key, assets } = seal(files);
  const url =
    'https://release-assets.githubusercontent.com/github-production-release-asset/1/test?sig=test&se=' +
    new Date(Date.now() + 600000).toISOString();
  const manifest = {
    ...expected,
    key,
    assets: assets.map(({ hash }, i) => ({ hash, url: url + '&i=' + i })),
  };
  const download = async (u, options) => {
    assert.equal(options.redirect, 'error');
    const bytes = assets[Number(u.searchParams.get('i'))].bytes;
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  };
  for (const bad of [
    { commit: 'b'.repeat(40) },
    { target: 'preview' },
    { assets: manifest.assets.slice(1) },
    { assets: manifest.assets.toReversed() },
    { key: '0'.repeat(64) },
  ]) {
    await assert.rejects(assemble({ ...manifest, ...bad }, expected, output, download));
    assert.ok(!existsSync(output));
  }
  await assemble(manifest, expected, output, download);
  assert.deepEqual(readdirSync(output).sort(), [...names, '404.html', '_headers'].sort());
  names.forEach((name, i) => assert.ok(readFileSync(join(output, name)).equals(files[i])));
  await assert.rejects(assemble(manifest, expected, output, download));
});

test('rejects invalid or unsafe input and untrusted staging URLs', () => {
  for (const value of [
    '',
    'plain',
    '<html><iframe srcdoc="x">',
    '<html><form>',
    '<html><script src="x">',
    '<html><meta http-equiv=refresh>',
    Buffer.from([255]),
    Buffer.alloc(limit),
  ]) {
    assert.throws(() => validate(Buffer.from(value)));
  }
  for (const url of [
    'https://example.org',
    'http://release-assets.githubusercontent.com/',
    'https://release-assets.githubusercontent.com/github-production-release-asset/x?sig=a&se=2020-01-01',
  ])
    assert.throws(() => signedUrl(url));
});
test('deployment output discloses only a confirmed unique hostname', () => {
  const host = 'abcd1234.bens-field-notes.pages.dev';
  const success = '✨ Deployment complete! Take a peek over at https://' + host;
  for (const input of [
    success,
    success + '.example.com',
    success + '\n' + success,
    'https://' + host,
  ]) {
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
