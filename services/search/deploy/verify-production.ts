import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { deploymentDirectory, readImageLock, validatePreparedEnvironment } from './prepare-production.ts';

// This command validates local configuration and already-present images. It
// does not pull/build images, start a service, publish DNS, or create an account.
try {
  if (process.argv.length !== 3) throw new Error('Usage: node verify-production.ts PATH_TO_PREPARED_ENV');
  const envFile = resolve(process.argv[2]);
  const environment = await validatePreparedEnvironment(envFile);
  const childEnvironment = {...process.env, ...environment};
  const config = spawnSync('docker', ['compose', '--env-file', envFile, '-f', join(deploymentDirectory, 'compose.production.yaml'), 'config', '--format', 'json'], {env: childEnvironment, encoding: 'utf8', timeout: 30_000, maxBuffer: 2_000_000});
  if (config.error || config.status !== 0) {
    console.log(JSON.stringify({preparedConfiguration: 'passed', dockerComposeValidation: 'not-completed', containerBuild: 'not-run', containerRuntime: 'not-run', reason: config.error && 'code' in config.error ? String(config.error.code) : 'Docker Compose unavailable or rejected configuration'}, null, 2));
    process.exitCode = 2;
  } else {
    // Never print rendered Compose configuration: it contains the secret.
    const rendered = JSON.parse(config.stdout);
    if (rendered.services.api.environment.TRUSTED_PROXY_IPS !== '172.30.240.2' ||
        rendered.services.caddy.networks.proxy.ipv4_address !== '172.30.240.2' ||
        rendered.services.api.ports?.length || rendered.services.searxng.ports?.length ||
        rendered.networks.proxy.internal !== true ||
        rendered.services.caddy.image !== environment.CADDY_IMAGE || rendered.services.searxng.image !== environment.SEARXNG_IMAGE ||
        rendered.services.api.build.args.NODE_IMAGE !== environment.NODE_IMAGE) throw new Error('Rendered deployment differs from the reviewed trust or image boundary.');
    const inspected = spawnSync('docker', ['image', 'inspect', environment.SEARXNG_IMAGE], {encoding: 'utf8', timeout: 30_000, maxBuffer: 2_000_000});
    if (inspected.error || inspected.status !== 0) throw new Error('Compose configuration passed, but the pinned SearXNG image must be present in the selected Docker daemon before image verification can finish.');
    const image = JSON.parse(inspected.stdout)[0];
    const lock = await readImageLock();
    if (image.Config?.Labels?.['org.opencontainers.image.revision'] !== lock.images.searxng.sourceCommit ||
        image.Config?.Labels?.['org.opencontainers.image.licenses'] !== 'AGPL-3.0-or-later') throw new Error('The selected image does not match the published SearXNG source/license.');
    console.log(JSON.stringify({preparedConfiguration: 'passed', dockerComposeValidation: 'passed', searxngSourceIdentity: 'passed', containerBuild: 'not-run-by-this-command', containerRuntime: 'not-run-by-this-command'}, null, 2));
  }
} catch (error) { console.error(error instanceof Error ? error.message : 'Validation failed.'); process.exitCode = 1; }
