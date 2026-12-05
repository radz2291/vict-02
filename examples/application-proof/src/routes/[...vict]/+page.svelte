<script lang="ts">
  // Generic catch-all rendering boundary: EVERY application route renders
  // through this one file. There is deliberately no manual page shell for
  // the declared screen — the compiled plan (built server-side from the
  // neutral definition) drives the host, and every action crosses the
  // /api/act server boundary where authorization and effect policy live.
  import { createProofComponentRegistry } from '$lib/host/proof-renderer.js';
  import ApplicationHost from '$lib/host/ApplicationHost.svelte';

  let { data }: { data: { plan: Record<string, unknown>; rows: readonly Record<string, unknown>[] } } = $props();

  // Fixed presentation wiring for the pre-existing proof action. Neither
  // the request nor the selected behavior binding can change these fields.
  const capabilityPresentation = {
    'act.summarize': { formId: 'f.note', resultField: 'summary' },
  } as const;

  // The trusted local component registry lives OUTSIDE the serializable
  // definition; the plan carries only cmp.badge@1. The registry factory is
  // shared with the server-side release compilation so the deployed
  // component identity always comes from the SAME actual registry.
  const registry = createProofComponentRegistry();

  const dispatch = async (
    actionId: string,
    input?: unknown,
  ): Promise<{ ok: boolean; value?: unknown; code?: string; message?: string }> => {
    const response = await fetch('/api/act', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actionId, input }),
    });
    return (await response.json()) as { ok: boolean; value?: unknown; code?: string; message?: string };
  };
</script>

<svelte:head><title>Vict Stage 04 Proof</title></svelte:head>

<ApplicationHost
  plan={data.plan as never}
  {registry}
  {dispatch}
  {capabilityPresentation}
  rows={data.rows}
/>
