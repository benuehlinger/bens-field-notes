import { join } from 'node:path';
import { assemble } from './release.mjs';

try {
  const { STATIC_RELEASE, TARGET, GITHUB_SHA, RUNNER_TEMP } = process.env;
  const manifest = JSON.parse(Buffer.from(STATIC_RELEASE, 'base64').toString());
  await assemble(manifest, { target: TARGET, commit: GITHUB_SHA }, join(RUNNER_TEMP, 'pages'));
} catch {
  console.error('Assembly failed. Check the target, commit, signed URL expiry and file integrity.');
  process.exitCode = 1;
}
