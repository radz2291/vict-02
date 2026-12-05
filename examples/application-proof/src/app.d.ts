// See https://svelte.dev/docs/kit/types#app.d.ts
import type { ActionResult, ApplicationPlan } from '@victframework/application';

declare global {
  namespace App {
    interface Locals {
      /** Legacy Stage 2 read-only SSR proof: no action authority. */
      cf02MountedPlan?: Pick<ApplicationPlan, 'routes' | 'toJSON'>;
      /** One request's trusted mount: its render plan and execution belong to the same release. */
      cf02MountedApplication?: {
        readonly plan: Pick<ApplicationPlan, 'routes' | 'toJSON'>;
        listNotes(): Promise<readonly Record<string, unknown>[]>;
        dispatch(actionId: string, input?: unknown): Promise<ActionResult>;
      };
    }
  }
}

export {};
