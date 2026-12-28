import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { prepare, unpack } from './release.mjs';

const dir = join(homedir(), '.config/bens-field-notes/private');
const passwordFile = join(dir, 'password');
const releaseFile = join(dir, 'release.json');
const options = { flag: 'wx', mode: 0o600 };

function password() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw Error();
  chmodSync(dir, 0o700);
  for (const [file, value] of [
    [join(dir, '.gitignore'), '*\n'],
    [passwordFile, randomBytes(32).toString('base64url')],
  ]) {
    try {
      writeFileSync(file, value, options);
    } catch (error) {
      if (error.code !== 'EEXIST' || !lstatSync(file).isFile()) throw error;
    }
    chmodSync(file, 0o600);
  }
  if (!readFileSync(join(dir, '.gitignore'), 'utf8').split('\n').includes('*')) throw Error();
  const value = readFileSync(passwordFile, 'utf8');
  if (
    Buffer.from(value, 'base64url').length !== 32 ||
    Buffer.from(value, 'base64url').toString('base64url') !== value
  )
    throw Error();
  return value;
}

function readExternal(path) {
  if (!isAbsolute(path)) throw Error();
  const file = realpathSync(path);
  const info = statSync(file);
  if (!info.isFile() || info.nlink !== 1) throw Error();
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

const [, , command, ...args] = process.argv;
try {
  if (command === 'init' && !args.length) {
    password();
    console.log('Local password ready.');
  } else if (command === 'prepare' && args.length === 1) {
    const parts = prepare(readExternal(args[0]), password());
    unpack(parts);
    const temp = releaseFile + '.' + randomBytes(8).toString('hex');
    writeFileSync(temp, JSON.stringify(parts), options);
    renameSync(temp, releaseFile);
    console.log('Prepared locally. No upload.');
  } else if (command === 'upload' && args.length === 1 && args[0] === '--approved') {
    const parts = JSON.parse(readFileSync(releaseFile, 'utf8'));
    unpack(parts);
    const { count } = JSON.parse(parts.HOME_MANIFEST);
    const names = Array.from({ length: count }, (_, i) => 'HOME_PART_' + String(i).padStart(2, '0'));
    for (const name of [...names, 'HOME_MANIFEST']) {
      execFileSync('gh', ['secret', 'set', name, '--repo', 'github.com/benuehlinger/bens-field-notes'], {
        input: parts[name],
        stdio: ['pipe', 'ignore', 'ignore'],
      });
    }
    console.log('Secrets updated. No deployment requested.');
  } else throw Error();
} catch {
  console.error('Private release failed. Check the command, input, permissions and release state.');
  process.exitCode = 1;
}
