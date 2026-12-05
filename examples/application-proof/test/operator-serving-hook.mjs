import { error } from '@sveltejs/kit';
import { randomUUID } from 'node:crypto';

function readMountedPlan() {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      process.off('message', onMessage);
      reject(new Error('Privately mounted plan was unavailable.'));
    }, 5000);
    function onMessage(message) {
      if (message?.type !== 'operator-plan' || message.id !== id) return;
      process.off('message', onMessage);
      clearTimeout(timer);
      resolve(message.plan);
    }
    process.on('message', onMessage);
    process.send({ type: 'read-operator-plan', id });
  });
}

// This hook is loaded by the test runner only. It cannot authorize an
// installation. The parent callback reads what the host already mounted.
export async function handle({ event, resolve }) {
  if (event.request.method !== 'GET' || event.url.pathname !== '/') {
    throw error(404, 'Only the proof SSR page is available.');
  }
  const plan = await readMountedPlan();
  if (!plan || !Array.isArray(plan.routes) || typeof plan.applicationVersion !== 'string') {
    throw error(503, 'No application plan is mounted.');
  }
  event.locals.cf02MountedPlan = { routes: plan.routes, toJSON: () => plan };
  event.setHeaders({ 'x-fixture-application-version': plan.applicationVersion, 'cache-control': 'no-store' });
  return resolve(event);
}
