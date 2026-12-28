import { isUtf8 } from 'node:buffer';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'parse5';

export const names = ['index.html', 'lookbook.html', 'moodboard.html'];
export const limit = 25 * 1024 * 1024;
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function validate(bytes) {
  if (!bytes.length || bytes.length >= limit || !isUtf8(bytes)) throw Error();
  const html = bytes.toString();
  if (!/^\s*(?:<!doctype\s+html\b|<html\b)/i.test(html) || html.includes('\0')) throw Error();
  function inspect(node, nested = false) {
    const attrs = Object.fromEntries((node.attrs ?? []).map((a) => [a.name, a.value]));
    if (
      ['base', 'object', 'embed'].includes(node.tagName) ||
      (node.tagName === 'form' && (!nested || attrs.action)) ||
      attrs['http-equiv']?.toLowerCase().trim() === 'refresh' ||
      (node.tagName === 'script' && 'src' in attrs) ||
      (node.tagName === 'link' && /preconnect|dns-prefetch|preload|stylesheet/i.test(attrs.rel)) ||
      (node.tagName === 'iframe' &&
        (!('srcdoc' in attrs) ||
          'src' in attrs ||
          !('sandbox' in attrs) ||
          /allow-same-origin/i.test(attrs.sandbox)))
    )
      throw Error();
    if (node.tagName === 'iframe') inspect(parse(attrs.srcdoc), true);
    for (const child of node.childNodes ?? []) inspect(child, nested);
    if (node.content) inspect(node.content, nested);
  }
  inspect(parse(html));
}

export function seal(files) {
  if (files.length !== names.length) throw Error();
  const key = randomBytes(32);
  const assets = files.map((file, i) => {
    validate(file);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(names[i]));
    const bytes = Buffer.concat([iv, cipher.update(file), cipher.final(), cipher.getAuthTag()]);
    return { bytes, hash: sha(bytes) };
  });
  return { key: key.toString('hex'), assets };
}

export function signedUrl(value) {
  const url = new URL(value);
  const ttl = Date.parse(url.searchParams.get('se')) - Date.now();
  if (
    url.origin !== 'https://release-assets.githubusercontent.com' ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith('/github-production-release-asset/') ||
    !url.searchParams.get('sig') ||
    !(ttl > 0 && ttl <= 7200000)
  )
    throw Error();
  return url;
}

export async function assemble(
  { key, assets, target, commit },
  expected,
  output,
  download = fetch,
) {
  if (
    target !== 'production' ||
    target !== expected.target ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    commit !== expected.commit ||
    !/^[a-f0-9]{64}$/.test(key) ||
    !Array.isArray(assets) ||
    assets.length !== names.length
  )
    throw Error();
  const files = [];
  for (const { url, hash } of assets) {
    const response = await download(signedUrl(url), {
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
    });
    const size = Number(response.headers.get('content-length'));
    if (
      response.status !== 200 ||
      !(size > 28 && size < limit + 28) ||
      response.headers.has('content-encoding')
    )
      throw Error();
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== size || sha(bytes) !== hash) throw Error();
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(key, 'hex'),
      bytes.subarray(0, 12),
    );
    decipher.setAAD(Buffer.from(names[files.length]));
    decipher.setAuthTag(bytes.subarray(-16));
    const file = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    validate(file);
    files.push(file);
  }
  mkdirSync(output, { mode: 0o700 });
  const write = (name, data) =>
    writeFileSync(join(output, name), data, { flag: 'wx', mode: 0o600 });
  files.forEach((file, i) => write(names[i], file));
  write('404.html', '<!doctype html><title>Not found</title><h1>Not found</h1>');
  write('_headers', readFileSync(new URL('./_headers', import.meta.url)));
}
