/// <reference types="vite/client" />

import {
  createComponentRegistry,
  type ApplicationPlan,
  type ActionResult,
} from '@victframework/application';
import { renderVictApplication } from '@victframework/ui-svelte';
import '@victframework/ui-svelte/styles.css';

const registry = createComponentRegistry('shift.svelte', '1');
type Row = Record<string, unknown>;
interface Snapshot {
  plan: ApplicationPlan;
  generation: string;
  reminders: Row[];
  desk: Row;
  role: 'editor' | 'viewer' | null;
}
async function bootstrap(): Promise<Snapshot> {
  const response = await fetch('/api/desk', { cache: 'no-store' });
  if (!response.ok) throw Error('Shift Desk could not load the selected application.');
  return response.json() as Promise<Snapshot>;
}
const target = document.querySelector<HTMLElement>('#app')!;
const roleStatus = document.querySelector<HTMLElement>('#current-role')!;
void (async () => {
  let data = await bootstrap();
  roleStatus.textContent = data.role ?? 'No role selected';
  const props = (snapshot: Snapshot) => ({
    plan: snapshot.plan,
    record: snapshot.desk,
    viewData: {
      'shift.reminder-view': { rows: snapshot.reminders },
      'shift.desk-view': { record: snapshot.desk },
    },
  });
  const mounted = renderVictApplication({
    ...props(data),
    registry,
    path: window.location.pathname,
    target,
    async dispatch(actionId, raw): Promise<ActionResult> {
      const { __identity, ...input } = (raw ?? {}) as Row;
      const response = await fetch('/api/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionId,
          generation: data.generation,
          input,
          ...(typeof __identity === 'string' ? { recordId: __identity } : {}),
        }),
      });
      return response.json() as Promise<ActionResult>;
    },
    async onInvalidate() {
      data = await bootstrap();
      mounted.update(props(data));
    },
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-role]')) {
    button.addEventListener('click', async () => {
      const response = await fetch('/api/fixture/session?role=' + button.dataset.role, {
        method: 'POST',
      });
      if (response.ok) window.location.reload();
      else roleStatus.textContent = 'Could not select fixture role';
    });
  }
})().catch(() => {
  target.textContent = 'Shift Desk could not start. Check the local process.';
});
