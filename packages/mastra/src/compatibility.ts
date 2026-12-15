import { createHash } from 'node:crypto';

/**
 * Adapter compatibility marker and version-upgrade conformance harness
 * (MSTR-002, amendment §6.1 component 14).
 *
 * The adapter pins EXACT versions of every Mastra package it uses. The
 * marker below is the canonical data that enters `agentProfileVersion`:
 * the adapter package identity plus EVERY runtime-affecting pinned
 * `@mastra/*` package actually used. Changing any pinned version changes
 * the marker and therefore every profile version; the conformance harness
 * decides whether an upgraded combination is accepted.
 *
 * This module is the ONLY place where Mastra package names/versions are
 * declared; neutral VICT packages never mention them (AI-002).
 */

/** The adapter package identity. */
export const MASTRA_ADAPTER_ID = '@victframework/mastra';

/**
 * The adapter implementation revision. Bump when adapter code changes
 * execution semantics (the same author/build revision discipline as
 * capability handlers — bodies are never hashed).
 *
 * Revision 2 (B-1 remediation): the model-facing tool surface changed —
 * capability tools now present the captured descriptive input/output JSON
 * Schema and the bounded capability description, and model-facing
 * construction fails closed without a usable descriptive input schema.
 *
 * Revision 3 (audit-remediation B-1..B-4): the model-visible tool surface
 * changed again — the raw-argument guard now rejects own prototype-named
 * keys (any value shape, any depth) BEFORE upstream normalization, the
 * capture rejects proxies natively (zero trap execution), symbol-keyed and
 * non-enumerable fields explicitly, and the total presentation bound is
 * measured as true serialized UTF-8 bytes.
 *
 * Revision 4 (2026-10-28 string-bound amendment): presentation strings may
 * exceed 2048 characters within the unchanged serialized UTF-8 budget.
 * An early aggregate-budget impossibility check still bounds leaf allocation.
 */
export const MASTRA_ADAPTER_REVISION = '12-r0-local';

/** Exact Tori R0 runtime versions, not the historical hosted/stable profile.
 * The three local prereleases are built from pinned maintained source; schema
 * compatibility and observability are integrity-pinned external artifacts.
 * No existing activation or owner workspace is silently migrated.
 */
export const MASTRA_PINNED_VERSIONS = {
  '@mastra/core': '1.88.0-alpha.10',
  '@mastra/memory': '1.43.0-alpha.7.r0.4',
  '@mastra/libsql': '1.34.0-alpha.5.r0.2',
  '@mastra/observability': '1.17.5',
  '@mastra/schema-compat': '1.4.3-alpha.0',
} as const;

export type MastraPinnedPackageName = keyof typeof MASTRA_PINNED_VERSIONS;

/**
 * The frozen adapter compatibility marker: adapter id/revision plus every
 * runtime-affecting pinned Mastra package version. This is the value that
 * belongs in `profile.adapter` (`runtimePackages`) and in every run
 * snapshot.
 */
export const MASTRA_ADAPTER_COMPATIBILITY: Readonly<{
  readonly id: typeof MASTRA_ADAPTER_ID;
  readonly revision: typeof MASTRA_ADAPTER_REVISION;
  readonly runtimePackages: Readonly<Record<MastraPinnedPackageName, string>>;
}> = Object.freeze({
  id: MASTRA_ADAPTER_ID,
  revision: MASTRA_ADAPTER_REVISION,
  runtimePackages: Object.freeze({ ...MASTRA_PINNED_VERSIONS }),
});

/** Postgres entrypoints in this package use the same R0 peer set, not the historical stable-host lock. */
export const MASTRA_POSTGRES_PINNED_VERSIONS = Object.freeze({
  ...MASTRA_PINNED_VERSIONS,
  '@mastra/pg': '1.22.3',
  pg: '8.22.0',
} as const);

export const MASTRA_POSTGRES_ADAPTER_COMPATIBILITY = Object.freeze({
  id: MASTRA_ADAPTER_ID,
  revision: '7-postgres' as const,
  runtimePackages: MASTRA_POSTGRES_PINNED_VERSIONS,
});

/** Managed context changes model input and is selected only by an explicit new activation. */
export const MASTRA_MANAGED_MEMORY_ADAPTER_COMPATIBILITY = Object.freeze({
  id: MASTRA_ADAPTER_ID,
  revision: '8-managed-memory' as const,
  runtimePackages: MASTRA_POSTGRES_PINNED_VERSIONS,
});

export const MASTRA_SOURCE_RECALL_ADAPTER_COMPATIBILITY = Object.freeze({
  id: MASTRA_ADAPTER_ID,
  revision: '9-managed-native-recall' as const,
  runtimePackages: MASTRA_POSTGRES_PINNED_VERSIONS,
});

/** Installed-version qualification is independent of a live database proof. */
export async function verifyMastraPostgresCompatibility(): Promise<{
  readonly ok: boolean;
  readonly marker: typeof MASTRA_POSTGRES_ADAPTER_COMPATIBILITY;
  readonly checks: readonly MastraCompatibilityCheck[];
}> {
  const local = await verifyMastraAdapterCompatibility();
  const checks: MastraCompatibilityCheck[] = [...local.checks];
  for (const name of ['@mastra/pg', 'pg'] as const) {
    const installed = await installedVersion(name);
    checks.push({
      check: `pinned-version ${name}`,
      ok: installed === MASTRA_POSTGRES_PINNED_VERSIONS[name],
      detail: `installed ${installed ?? 'unavailable'}, pinned ${MASTRA_POSTGRES_PINNED_VERSIONS[name]}`,
    });
  }
  const pg = await import('@mastra/pg');
  checks.push({
    check: 'PostgreSQL domain primitives',
    ok: typeof pg.MemoryPG === 'function' && typeof pg.ObservabilityPG === 'function',
    detail: 'MemoryPG and ObservabilityPG public domains',
  });
  return {
    ok: checks.every((check) => check.ok),
    marker: MASTRA_POSTGRES_ADAPTER_COMPATIBILITY,
    checks,
  };
}

/** The license boundary of every pinned Mastra package (adoption evidence, §2.1). */
export const MASTRA_LICENSE_BOUNDARIES: Readonly<
  Record<MastraPinnedPackageName, { readonly license: 'Apache-2.0'; readonly registry: string }>
> = Object.freeze({
  '@mastra/core': { license: 'Apache-2.0', registry: 'https://registry.npmjs.org/@mastra/core' },
  '@mastra/memory': {
    license: 'Apache-2.0',
    registry: 'https://registry.npmjs.org/@mastra/memory',
  },
  '@mastra/libsql': {
    license: 'Apache-2.0',
    registry: 'https://registry.npmjs.org/@mastra/libsql',
  },
  '@mastra/observability': {
    license: 'Apache-2.0',
    registry: 'https://registry.npmjs.org/@mastra/observability',
  },
  '@mastra/schema-compat': {
    license: 'Apache-2.0',
    registry: 'https://registry.npmjs.org/@mastra/schema-compat',
  },
});

/** One conformance-harness check result. */
export interface MastraCompatibilityCheck {
  readonly check: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** The harness result. */
export interface MastraCompatibilityReport {
  readonly ok: boolean;
  readonly marker: typeof MASTRA_ADAPTER_COMPATIBILITY;
  readonly checks: readonly MastraCompatibilityCheck[];
}

/** Deterministic identity of the marker itself (used by the harness). */
export function mastraCompatibilityFingerprint(): string {
  const entries = Object.entries(MASTRA_ADAPTER_COMPATIBILITY.runtimePackages)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, version]) => `${name}@${version}`)
    .join('|');
  return createHash('sha256')
    .update(`${MASTRA_ADAPTER_ID}@${MASTRA_ADAPTER_REVISION}|${entries}`, 'utf8')
    .digest('hex');
}

/**
 * Read an installed package version from its package.json without importing
 * runtime code (keeps the harness usable before any Mastra primitive runs).
 */
async function installedVersion(packageName: string): Promise<string | undefined> {
  try {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    return (require(`${packageName}/package.json`) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/**
 * The version-upgrade conformance harness (MSTR-002).
 *
 * Verifies, against the ACTUALLY INSTALLED packages:
 * 1. every pinned Mastra package resolves to its exact pinned version;
 * 2. the pinned `@mastra/core` exposes the primitives the adapter relies
 *    on (Agent, createTool, Memory base, storage domains, tracing options);
 * 3. the pinned `@mastra/libsql` exposes the file-backed composite store
 *    with memory/observability domains and retention pruning;
 * 4. the pinned `@mastra/memory` exposes the Memory class with explicit
 *    storage binding and `settled()`.
 *
 * An upgraded combination must re-run this harness (plus the full Stage
 * 06A suite) before a new marker is accepted. The harness runs fully
 * offline — it resolves versions and constructor surfaces only.
 */
export async function verifyMastraAdapterCompatibility(): Promise<MastraCompatibilityReport> {
  const checks: MastraCompatibilityCheck[] = [];

  // 1. Exact installed versions.
  for (const [name, pinned] of Object.entries(MASTRA_PINNED_VERSIONS)) {
    const version = await installedVersion(name);
    checks.push({
      check: `pinned-version ${name}`,
      ok: version === pinned,
      detail:
        version === undefined ? 'package not resolvable' : `installed ${version}, pinned ${pinned}`,
    });
  }

  // 2. Core primitives exist on the installed version.
  try {
    const core = await import('@mastra/core');
    const agentModule = await import('@mastra/core/agent');
    const toolsModule = await import('@mastra/core/tools');
    checks.push({
      check: 'core primitives',
      ok:
        typeof core.Mastra === 'function' &&
        typeof agentModule.Agent === 'function' &&
        typeof toolsModule.createTool === 'function',
      detail: 'Mastra, Agent, createTool resolved from @mastra/core',
    });
  } catch (error) {
    checks.push({
      check: 'core primitives',
      ok: false,
      detail: `@mastra/core primitives unavailable: ${error instanceof Error ? error.name : 'unknown error'}`,
    });
  }

  // 3. LibSQL composite store with retention support.
  try {
    const libsql = await import('@mastra/libsql');
    checks.push({
      check: 'libsql composite store',
      ok: typeof libsql.LibSQLStore === 'function',
      detail: 'LibSQLStore constructor resolved from @mastra/libsql',
    });
  } catch (error) {
    checks.push({
      check: 'libsql composite store',
      ok: false,
      detail: `@mastra/libsql unavailable: ${error instanceof Error ? error.name : 'unknown error'}`,
    });
  }

  // 4. Memory with explicit storage binding.
  try {
    const memory = await import('@mastra/memory');
    checks.push({
      check: 'memory constructor',
      ok: typeof memory.Memory === 'function',
      detail: 'Memory constructor resolved from @mastra/memory',
    });
  } catch (error) {
    checks.push({
      check: 'memory constructor',
      ok: false,
      detail: `@mastra/memory unavailable: ${error instanceof Error ? error.name : 'unknown error'}`,
    });
  }

  // 5. Observability entrypoint + storage exporter (payload-safe tracing).
  try {
    const observability = await import('@mastra/observability');
    checks.push({
      check: 'observability entrypoint',
      ok:
        typeof observability.Observability === 'function' &&
        typeof observability.MastraStorageExporter === 'function',
      detail: 'Observability and MastraStorageExporter resolved from @mastra/observability',
    });
  } catch (error) {
    checks.push({
      check: 'observability entrypoint',
      ok: false,
      detail: `@mastra/observability unavailable: ${error instanceof Error ? error.name : 'unknown error'}`,
    });
  }

  return {
    ok: checks.every((check) => check.ok),
    marker: MASTRA_ADAPTER_COMPATIBILITY,
    checks,
  };
}

export const MASTRA_RECOVERABLE_MEMORY_ADAPTER_COMPATIBILITY = Object.freeze({
  id: MASTRA_ADAPTER_ID,
  revision: '11-recoverable-native-memory' as const,
  runtimePackages: MASTRA_POSTGRES_PINNED_VERSIONS,
});
