import { error } from '@sveltejs/kit';

const lookup = Symbol.for('vict.cf02.stage3.test.request-host');

export async function handle({ event, resolve }) {
  // Only this test configuration installs the lookup. No request argument
  // can nominate another mount; the loopback listener selects it privately.
  const mounted = globalThis[lookup]?.();
  if (!mounted) throw error(503, 'The proof host is not mounted.');
  event.locals.cf02MountedApplication = mounted;
  event.setHeaders({
    'cache-control': 'no-store',
    'x-fixture-release-version': mounted.releaseVersion,
    'x-fixture-activation-version': mounted.activationVersion,
  });
  return resolve(event);
}
