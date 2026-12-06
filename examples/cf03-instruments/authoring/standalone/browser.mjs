import { createComponentRegistry } from '@victframework/application';
import { renderVictApplication } from '@victframework/ui-svelte';
import '@victframework/ui-svelte/styles.css';
const registry = createComponentRegistry('calibration.svelte', '1');
const bootstrap = async () =>
  fetch('/api/current').then((res) => {
    if (!res.ok) throw Error('Application not available');
    return res.json();
  });
let current = await bootstrap();
const props = ({ plan, row }) => ({ plan, record: row });
const mounted = renderVictApplication({
  ...props(current),
  registry,
  path: location.pathname,
  target: document.querySelector('#app'),
  async dispatch(actionId, raw) {
    const { __identity, ...input } = raw ?? {};
    const response = await fetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionId,
        generation: current.generation,
        input,
        ...(typeof __identity === 'string' ? { recordId: __identity } : {}),
      }),
    });
    return response.json();
  },
  async onInvalidate() {
    current = await bootstrap();
    mounted.update(props(current));
  },
});
for (const button of document.querySelectorAll('[data-role]')) {
  button.addEventListener('click', async () => {
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: button.dataset.role }),
    });
    if (response.ok) location.reload();
  });
}
document.querySelector('#role').textContent = current.role || 'Choose role';
