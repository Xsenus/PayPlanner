import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileHash } from '../prepare-deployment-plan.mjs';

const sha256 = /^[a-f0-9]{64}$/;
const artifactId = /^[1-9][0-9]{0,19}$/;

export function verifyArtifactId(value) {
  assert.match(value ?? '', artifactId, 'Expected one exact artifact ID from this Actions run');
}

export function verifyFile(path, digest) {
  assert.match(digest ?? '', sha256, 'Expected a producer SHA-256');
  assert.equal(fileHash(path), digest, 'Release file differs from the qualified producer');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, path, value] = process.argv.slice(2);
  if (action === 'verify-artifact-id') {
    verifyArtifactId(path);
  } else if (action === 'verify') {
    verifyFile(path, value);
  } else {
    assert.equal(action, 'seal');
    const digest = fileHash(path);
    appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${digest}\n`);
  }
}
