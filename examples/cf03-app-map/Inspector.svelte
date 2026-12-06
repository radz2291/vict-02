<script lang="ts">
  import { onMount } from 'svelte';
  import type { AppInspectorModel, AppInspectorScopedReceipt } from '@victframework/application';
  import { PreprojectedStructureExplorer, StructureExplorer, changeSelection, primaryItem, type WorkspaceItem, type WorkspaceSelection } from '@victframework/ui-structure-svelte';
  import { applicationGraph, fromCanvasItem, graphItem, toCanvasItem } from './graph.js';
  import type { OpenSourceLocation, RevisionComparison } from './inspection-types.js';
  import { context, descriptors, graphCompilation, uiDocument, uiGraph } from './ui-graph-fixture.js';

  let pane = $state<'shift' | 'graph' | 'designer'>('shift');
  let model = $state<AppInspectorModel>();
  let loading = $state(false);
  let error = $state(false);
  let showAll = $state(false);
  let showStamps = $state(false);
  let selected = $state<WorkspaceItem | null>(null);
  let designerItems = $state<WorkspaceSelection>();
  let focusRequest = $state<{ item: WorkspaceItem }>();
  let attemptId = $state('');
  let observed = $state<{ state: string; receipt?: AppInspectorScopedReceipt }>();
  let sourceView = $state<OpenSourceLocation | { state: 'unavailable' }>();
  let comparison = $state<RevisionComparison | { state: 'unavailable' }>();
  let sourceRequest = 0;
  let comparisonRequest = 0;
  let pending = 0;

  const graph = $derived(pane === 'shift' && model ? applicationGraph(model) : uiGraph);
  const canvasSelection = $derived(selected && pane === 'shift' ? toCanvasItem(selected) : selected);
  const canvasFocus = $derived(focusRequest && pane === 'shift' ? { item: toCanvasItem(focusRequest.item) } : focusRequest);
  const chosen = $derived(model?.entities.find((entity) => pane === 'shift' && entity.key === selected?.id));
  const wire = $derived(model?.relations.find((relation) => pane === 'shift' && relation.key === selected?.id));
  const fixtureNode = $derived(pane !== 'shift' && uiGraph.nodes.find((node) => node.id === selected?.id));
  const fixtureWire = $derived(pane !== 'shift' && uiGraph.edges.find((edge) => edge.id === selected?.id));
  const related = $derived(model?.relations.filter((relation) => relation.from === chosen?.key || relation.to === chosen?.key) ?? []);
  const canLook = $derived(chosen?.kind === 'action' || chosen?.kind === 'trigger');
  const mainKinds = ['route', 'action', 'trigger', 'workflow', 'agent', 'resource'];
  const outlineGroups = $derived(mainKinds.map((kind) => ({ kind, items: model?.entities.filter((item) => item.kind === kind) ?? [] })).filter((entry) => entry.items.length));
  const otherItems = $derived(model?.entities.filter((item) => !mainKinds.includes(item.kind)) ?? []);
  const designSelection = $derived<WorkspaceSelection>(designerItems ?? { documentId: uiDocument.id, items: selected ? [selected] : [] });
  const labels: Record<string, string> = {
    route: 'Routes', action: 'Actions', trigger: 'Schedules', workflow: 'Workflows',
    agent: 'Agents', resource: 'Data resources', draft: 'Draft source', saved: 'Saved source',
    compiled: 'Compiled candidate', installed: 'Installed selection', assembly: 'Installed assembly',
    current: 'Current', stale: 'Stale', absent: 'Absent', unavailable: 'Unavailable', matched: 'Matched',
    available: 'Available', inapplicable: 'Not applicable', unknown: 'Unknown',
  };
  const label = (key: string) => labels[key] ?? key.replaceAll('-', ' ');
  const freshness = $derived(model?.freshness === 'current' && model.layers.installed.state === 'current'
    ? 'Fresh' : model?.layers.installed.state === 'stale' || model?.freshness === 'stale'
      ? 'Stale' : 'Unverified');

  async function refresh() {
    if (loading) return;
    loading = true;
    pending += 1; observed = undefined;
    sourceRequest += 1; sourceView = undefined;
    comparisonRequest += 1; comparison = undefined;
    try {
      const res = await fetch('/api/map/structure', { cache: 'no-store' });
      if (!res.ok) throw Error('capture unavailable');
      model = await res.json();
      error = false;
      if (!selected && pane === 'shift') {
        const start = model?.entities.find((item) => item.kind === 'route');
        if (start) focus({ kind: 'node', id: start.key });
      }
    } catch { error = true; }
    finally { loading = false; }
  }
  onMount(() => void refresh());
  function choose(item: WorkspaceItem | undefined, items?: WorkspaceSelection) {
    designerItems = items;
    sourceRequest += 1; sourceView = undefined;
    pending += 1;
    selected = item ?? null;
    observed = undefined;
    attemptId = '';
  }
  function focus(item: WorkspaceItem) {
    choose(item);
    focusRequest = { item };
  }
  function open(next: typeof pane) {
    if (pane === next) return;
    const overlap = pane !== 'shift' && next !== 'shift';
    pane = next;
    if (!overlap) { choose(undefined); focusRequest = undefined; }
  }
  function lensQuery() {
    const stamp = model?.layers.installed;
    return stamp?.state === 'current'
      ? new URLSearchParams({ generation: stamp.generation, digest: stamp.structureDigest })
      : undefined;
  }
  async function openSource() {
    const query = lensQuery();
    if (!query || !chosen) return;
    query.set('subject', chosen.key);
    const request = ++sourceRequest;
    try {
      const result = await fetch('/api/map/source?' + query, { cache: 'no-store' });
      if (!result.ok) throw Error('Source unavailable');
      const source = await result.json();
      if (request === sourceRequest) sourceView = source;
    } catch {
      if (request === sourceRequest) sourceView = { state: 'unavailable' };
    }
  }
  async function compareRevisions() {
    const query = lensQuery();
    if (!query) return;
    if (comparison) { comparisonRequest += 1; comparison = undefined; return; }
    const request = ++comparisonRequest;
    try {
      const result = await fetch('/api/map/compare?' + query, { cache: 'no-store' });
      if (!result.ok) throw Error('Comparison unavailable');
      const rows = await result.json();
      if (request === comparisonRequest) comparison = rows;
    } catch {
      if (request === comparisonRequest) comparison = { state: 'unavailable' };
    }
  }
  async function lookup(event: SubmitEvent) {
    event.preventDefault();
    if (!chosen || !attemptId.trim()) return;
    const signature = ++pending;
    observed = undefined;
    try {
      const query = new URLSearchParams({ attempt: attemptId.trim(), subject: chosen.key });
      const res = await fetch('/api/map/attempt?' + query, { cache: 'no-store' });
      const result = res.ok || res.status === 403 ? await res.json() : { state: 'unavailable' };
      if (signature === pending) observed = result;
    } catch { if (signature === pending) observed = { state: 'unavailable' }; }
  }
</script>

<header class="mast">
  <span class="wordmark">VICT</span>
  <span class="mast-line"></span>
  <strong>App Map</strong>
  <span class="read-only">Read-only inspector</span>
</header>
<main>
  <section class="intro">
    <div>
      <p class="eyebrow">APPLICATION INSPECTION</p>
      <h1>{pane === 'shift' ? 'Shift Desk' : 'Edit plan'}</h1>
      <p>{pane === 'shift'
        ? 'Follow a route, action or schedule from its declaration to the installed app.'
        : 'Inspect the same authored UI in App Map and the Designer Structure view.'}</p>
    </div>
    {#if pane === 'shift'}
      <button class="quiet" onclick={refresh} disabled={loading}>{loading ? 'Checking…' : 'Refresh snapshot'}</button>
    {/if}
  </section>
  <nav aria-label="Inspection fixtures">
    <button class:active={pane === 'shift'} aria-pressed={pane === 'shift'} onclick={() => open('shift')}>Shift Desk</button>
    <button class:active={pane === 'graph'} aria-pressed={pane === 'graph'} onclick={() => open('graph')}>UI-only fixture</button>
    <button class:active={pane === 'designer'} aria-pressed={pane === 'designer'} onclick={() => open('designer')}>Designer comparison</button>
  </nav>
  {#if pane === 'shift'}
    {#if error}<p class="notice" role="status">Current snapshot unavailable. Any retained view is not verified current.</p>{/if}
    {#if model}
      <section class="layers" aria-label="Evidence layers">
        {#each (['draft','saved','compiled','installed'] as const) as layer}
          <div>
            <span>{label(layer)}</span>
            <strong data-layer={layer}>{layer === 'installed' && error ? 'Unavailable' : label(model.layers[layer].state)}</strong>
          </div>
        {/each}
        <div>
          <span>Snapshot</span>
          <strong class:stale={freshness === 'Stale' || error} data-freshness>{error ? 'Unverified' : freshness}</strong>
        </div>
        <div class="revision-buttons">
          <button class="quiet" aria-expanded={showStamps} onclick={() => showStamps = !showStamps}>Revision details</button>
          <button class="quiet" disabled={model.layers.installed.state !== 'current' || error}
            aria-expanded={!!comparison} onclick={compareRevisions}>Compare revisions</button>
        </div>
      </section>
      {#if comparison?.state === 'available'}
        <section class="comparison" aria-label="Revision comparison">
          <h2>Follow-up schedule</h2>
          <p data-interval-diff>{comparison.saved.schedule.intervalSeconds.toLocaleString('en-US')} seconds → {comparison.draft.schedule.intervalSeconds.toLocaleString('en-US')} seconds</p>
          <p>{comparison.saved.appVersion === comparison.draft.appVersion
            ? 'The base app version is unchanged. The schedule declaration and selected assembly are separate.'
            : 'The base app version also changed.'}</p>
          <div class="revision-grid">
            {#each [comparison.saved, comparison.draft, comparison.selected] as row}
              <div>
                <strong>{row.label}</strong>
                <p>Every {row.schedule.intervalSeconds.toLocaleString('en-US')} seconds · UTC</p>
                <details>
                  <summary>Source and version</summary>
                  <p>Schedule: {row.schedule.id}@{row.schedule.revision}</p>
                  <p>Source digest: <code>{row.sourceDigest}</code></p>
                  <p>Base app version: <code>{row.appVersion}</code></p>
                </details>
              </div>
            {/each}
          </div>
          <details class="selected-stamp">
            <summary>Selected release and assembly</summary>
            <p>Generation: <code>{comparison.selected.generation}</code></p>
            <p>Release: <code>{comparison.selected.releaseVersion}</code></p>
            <p>Assembly: <code>{comparison.selected.assemblyVersion}</code></p>
          </details>
        </section>
      {:else if comparison}
        <p role="status" class="notice">Revision comparison unavailable. Refresh the snapshot.</p>
      {/if}
      {#if showStamps}
        <dl class="stamps">
          <dt>Displayed app revision</dt><dd>{model.appVersion}</dd>
          <dt>Displayed structure digest</dt><dd>{model.structureDigest}</dd>
          {#if model.layers.compiled.state === 'available'}
            <dt>Compiled candidate</dt><dd>{model.layers.compiled.appVersion}</dd>
          {/if}
          <dt>Assembly</dt><dd>{label(model.layers.assembly.state)}</dd>
          {#if model.layers.installed.state === 'current' && !error}
            <dt>Installed generation</dt><dd data-generation>{model.layers.installed.generation}</dd>
            <dt>Installed release</dt><dd data-release>{model.layers.installed.releaseVersion}</dd>
          {/if}
        </dl>
      {/if}
    {/if}
  {:else}
    <p class="notice" data-ui-only>UI source only. Installed release, handler, workflow and observed run: not applicable.</p>
  {/if}

  {#if pane !== 'shift' || model}
    <section class="workspace" aria-label="Application workspace">
      <aside class="outline" aria-label="Outline">
        <h2>Outline</h2>
        {#if pane === 'shift'}
          {#each outlineGroups as group (group.kind)}
            <h3>{label(group.kind)}</h3>
            {#each group.items as item (item.key)}
              <button class:current={selected?.id === item.key} aria-pressed={selected?.id === item.key}
                data-outline={item.localId} onclick={() => focus(graphItem(graph, item.key))}>{item.label}</button>
            {/each}
          {/each}
          <button class="muted" aria-expanded={showAll} onclick={() => showAll = !showAll}>{showAll ? 'Hide supporting structure' : 'Show supporting structure'}</button>
          {#if showAll}
            {#each otherItems as item (item.key)}
              <button class:current={selected?.id === item.key} aria-pressed={selected?.id === item.key}
                data-outline={item.localId} onclick={() => focus(graphItem(graph, item.key))}>{item.label}</button>
            {/each}
          {/if}
        {:else}
          {#each uiGraph.nodes as node (node.id)}
            <button class:current={selected?.id === node.id} aria-pressed={selected?.id === node.id}
              data-outline={node.data.sourceId ?? node.id} onclick={() => focus(graphItem(uiGraph, node.id))}>{node.data.label}</button>
          {/each}
        {/if}
      </aside>
      <div class="middle">
        <h2>{pane === 'designer' ? 'Designer Structure' : 'Connections'}</h2>
        <div class="canvas" data-canvas={pane}>
          {#if pane === 'designer'}
            <StructureExplorer document={uiDocument} {context} {descriptors}
              revision={uiDocument.revision} selection={designSelection}
              onSelectionIntent={(items, operation) => {
                const next = changeSelection(designSelection, items, operation);
                choose(primaryItem(next), next);
              }}
              onSelect={() => {}} onMove={() => false} onNotice={() => {}} />
          {:else}
            <PreprojectedStructureExplorer {graph} graphId={pane === 'graph' ? uiDocument.id : model?.appId ?? 'shift'}
              revision={pane === 'graph' ? uiDocument.revision : model?.structureDigest ?? ''}
              selectedItem={canvasSelection} focusRequest={canvasFocus}
              onSelectionChange={(item) => choose(item && pane === 'shift' ? fromCanvasItem(item) : item)} />
          {/if}
        </div>
      </div>
      <aside class="detail" aria-label="Details">
        <h2>Details</h2>
        {#if chosen}
          <p class="eyebrow">{chosen.kind}</p>
          <h3 data-detail data-subject={chosen.localId}>{chosen.label}</h3>
          <p>{chosen.explanation}</p>
          <h4>Source</h4>
          {#if chosen.source.state === 'matched' && !error}
            {#if chosen.source.purpose}<p data-purpose>{chosen.source.purpose.text}</p>{/if}
            <p class="mono" data-source-location>{chosen.source.span.file}:{chosen.source.span.line}:{chosen.source.span.column}</p>
            {#if chosen.source.revisionState === 'saved' && model?.layers.installed.state === 'current'}
              <button class="quiet" onclick={openSource} aria-expanded={!!sourceView}>Open source location</button>
            {/if}
            {#if sourceView?.state === 'available'}
              <section class="source-location" aria-label="Declared source location" data-open-source role="status">
                <strong>{sourceView.name}</strong>
                <p class="mono">{sourceView.location.file}, lines {sourceView.location.line}–{sourceView.location.endLine}</p>
                {#if sourceView.excerpt}
                  <p class="mono" data-source-excerpt><span>{sourceView.excerpt.line}</span> <code>{sourceView.excerpt.text}</code></p>
                {/if}
                {#if sourceView.purpose}
                  <p>Authored purpose · line {sourceView.purpose.location.line}</p>
                  <p>{sourceView.purpose.text}</p>
                {/if}
                <p>Only the matched declaration location and approved source facts are shown.</p>
                <button class="quiet" onclick={() => { sourceRequest += 1; sourceView = undefined; }}>Close location</button>
              </section>
            {:else if sourceView}
              <p role="status" data-source-open-unavailable>Source location unavailable. Refresh the snapshot.</p>
            {/if}
          {:else}
            <p data-source-state>{error ? 'Unavailable' : label(chosen.source.state)}. No author purpose is asserted.</p>
          {/if}
          <h4>Observed attempt</h4>
          {#if canLook && !error}
            <p>Structure alone does not show that this ran.</p>
            <form onsubmit={lookup}>
              <label for="attempt">Known attempt ID</label>
              <input id="attempt" bind:value={attemptId} required maxlength="100" autocomplete="off" />
              <button class="quiet" type="submit">Look up receipt</button>
            </form>
            {#if observed}
              <div class="receipt" role="status" data-receipt={observed.state}>
                {#if observed.state === 'observed' && observed.receipt}
                  <strong>Observed receipt</strong>
                  <p>Provider effect: {observed.receipt.effect}.</p>
                  {#if observed.receipt.runStatus}
                    <p>Workflow run: {observed.receipt.runStatus}.</p>
                    <p class="mono">{observed.receipt.runId}</p>
                  {:else}
                    <p>Workflow run: not applicable to this direct action.</p>
                  {/if}
                {:else if observed.state === 'denied'}
                  Receipt access denied. Structural access does not grant receipt access.
                {:else if observed.state === 'absent'}
                  No receipt found for this known attempt. This does not establish whether it ran.
                {:else}
                  Receipt {label(observed.state).toLowerCase()}. No run outcome is asserted.
                {/if}
              </div>
            {/if}
          {:else}
            <p>{error ? 'Unavailable' : 'Not applicable to this selection'}.</p>
          {/if}
          {#if related.length}
            <h4>Connected to</h4>
            <ul>
              {#each related as relation (relation.key)}
                {@const other = model?.entities.find((entity) => entity.key === (relation.from === chosen?.key ? relation.to : relation.from))}
                <li><button class="text-button" data-related={other?.localId} data-relation={relation.kind} onclick={() => other && focus(graphItem(graph, other.key))}>
                  <span>{relation.from === chosen.key ? 'Out' : 'In'} · {relation.kind}</span>{other?.label ?? 'Unavailable'}
                </button></li>
              {/each}
            </ul>
          {/if}
        {:else if wire}
          <p class="eyebrow">Declared relationship</p><h3 data-detail>{wire.kind}</h3><p>{wire.explanation}</p>
          {#each [wire.from, wire.to] as endpoint}
            <button class="text-button" onclick={() => focus(graphItem(graph, endpoint))}>{model?.entities.find((entity) => entity.key === endpoint)?.label}</button>
          {/each}
        {:else if fixtureNode}
          <p class="eyebrow">Authored UI source</p><h3 data-detail>{fixtureNode.data.label}</h3>
          {#if fixtureNode.data.occurrence}<p class="mono" data-occurrence>{fixtureNode.data.occurrence}</p>{/if}
          <p>UI source only. No handler, workflow or run is described.</p>
        {:else if fixtureWire}
          <p class="eyebrow">Declared UI relationship</p><h3 data-detail>{fixtureWire.data?.role ?? 'Connection'}</h3>
          <p>{fixtureWire.data?.description ?? fixtureWire.data?.path}</p>
        {:else}
          <p>Choose a card or an item from the outline to see its purpose, links and evidence.</p>
        {/if}
      </aside>
    </section>
  {:else if !error}
    <p role="status">Reading Shift Desk structure…</p>
  {/if}

  {#if pane === 'shift' && model}
    <details class="coverage"><summary>Coverage and boundaries</summary><ul>
      {#each model.coverage as area}
        <li><span>{label(area.area)}</span><strong>{area.status}</strong>{area.reasonCode ? ' · ' + area.reasonCode : ''}</li>
      {/each}
    </ul></details>
  {:else if !graphCompilation.ok}
    <p role="alert">The UI-only fixture did not compile.</p>
  {/if}
</main>
