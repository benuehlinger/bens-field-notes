import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { limit, seal, signedUrl } from './release.mjs';

function readExternal(path) {
  if (!isAbsolute(path)) throw Error();
  const file = realpathSync(path);
  const info = statSync(file);
  if (!lstatSync(path).isFile() || info.size >= limit || !info.isFile() || info.nlink !== 1)
    throw Error();
  const trees = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .split('\0')
    .filter((s) => s.startsWith('worktree '))
    .map((s) => statSync(s.slice(9)));
  for (let d = dirname(file); d !== dirname(d); d = dirname(d)) {
    const { dev, ino } = statSync(d);
    if (trees.some((t) => t.dev === dev && t.ino === ino)) throw Error();
  }
  return readFileSync(file);
}

const staging = 'benuehlinger/bens-notes-sealed-staging';
const site = 'benuehlinger/bens-field-notes';
const gh = (...args) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const api = async (path, options = {}) =>
  fetch('https://api.github.com/repos/' + staging + path, {
    ...options,
    redirect: 'manual',
    headers: { Authorization: 'Bearer ' + token, ...options.headers },
  });
let token;
let tag;
try {
  const [command, ...paths] = process.argv.slice(2);
  if (
    !['check', 'stage-approved'].includes(command) ||
    paths.length !== 3 ||
    new Set(paths.map((p) => realpathSync(p))).size !== 3
  )
    throw Error();
  const { key, assets } = seal(paths.map(readExternal));
  if (command === 'check') {
    console.log('Three files validated locally.');
  } else {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
    }).trim();
    if (
      gh('api', '--hostname', 'github.com', 'repos/' + site + '/commits/main', '--jq', '.sha') !==
      commit
    )
      throw Error();
    token = gh('auth', 'token', '--hostname', 'github.com');
    const repo = await (await api('')).json();
    if (repo.id !== 1515607670 || repo.full_name !== staging || repo.private !== true)
      throw Error();
    tag = 'stage-' + randomBytes(12).toString('hex');
    const created = await api('/releases', {
      method: 'POST',
      body: JSON.stringify({ tag_name: tag, prerelease: true }),
    });
    if (created.status !== 201) throw Error();
    const { id } = await created.json();
    const manifest = { target: 'production', commit, key, assets: [] };
    for (const { bytes, hash } of assets) {
      const uploaded = await fetch(
        'https://uploads.github.com/repos/' +
          staging +
          '/releases/' +
          id +
          '/assets?name=' +
          hash +
          '.bin',
        {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
          body: bytes,
        },
      );
      if (uploaded.status !== 201) throw Error();
      const asset = await uploaded.json();
      const response = await api('/releases/assets/' + asset.id, {
        headers: { Accept: 'application/octet-stream' },
      });
      if (response.status === 200) {
        await response.body.cancel();
        console.error('GitHub streamed an asset without a signed redirect. Secret unchanged.');
        throw Error();
      }
      if (response.status !== 302) throw Error();
      const url = signedUrl(response.headers.get('location')).href;
      manifest.assets.push({ hash, url });
    }
    execFileSync('gh', ['secret', 'set', 'STATIC_RELEASE', '--repo', 'github.com/' + site], {
      input: Buffer.from(JSON.stringify(manifest)).toString('base64'),
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    console.log('Staged. Dispatch the reviewed main commit separately.');
  }
} catch {
  console.error('Static release failed. Check files, reviewed main commit and staging access.');
  process.exitCode = 1;
} finally {
  if (tag) console.log('Staging tag for cleanup:', tag);
}
