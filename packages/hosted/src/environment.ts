export type HostedConfigurationCode =
  | 'HOSTED_DATABASE_REQUIRED'
  | 'HOSTED_DATABASE_INVALID'
  | 'HOSTED_TLS_REQUIRED'
  | 'HOSTED_NAMESPACE_INVALID'
  | 'HOSTED_POOL_INVALID'
  | 'HOSTED_BUDGET_INVALID';

/** Fixed messages only: a URL, password, environment value or driver cause is never attached. */
export class HostedConfigurationError extends Error {
  constructor(readonly code: HostedConfigurationCode) {
    super(code);
    this.name = 'HostedConfigurationError';
  }
}

export interface HostedEnvironment {
  /** Sensitive trusted server configuration. Never serialize this object to a client or log it. */
  readonly connectionString: string;
  readonly namespace: string;
  readonly poolMax: number;
  /** Compatible with the PostgreSQL factory, which always verifies certificates. No disable switch. */
  readonly tls: { readonly ca?: string };
  readonly workMs: number;
  readonly settlementMs: number;
}

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  code: HostedConfigurationCode,
): number {
  if (value === undefined) return fallback;
  if (!/^[0-9]+$/.test(value)) throw new HostedConfigurationError(code);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new HostedConfigurationError(code);
  }
  return parsed;
}

/**
 * Read only documented server-side variables. Hosted credentials require verified TLS.
 * The separate PostgreSQL adapter's explicit loopback test mode is intentionally not
 * available through environment parsing; deployment variables cannot disable TLS.
 */
export function readHostedEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): HostedEnvironment {
  const connectionString = env['VICT_DATABASE_URL'];
  if (!connectionString) throw new HostedConfigurationError('HOSTED_DATABASE_REQUIRED');
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new HostedConfigurationError('HOSTED_DATABASE_INVALID');
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !url.password ||
    url.pathname.length < 2 ||
    url.hash
  ) {
    throw new HostedConfigurationError('HOSTED_DATABASE_INVALID');
  }
  // node-postgres can let ssl* URL parameters replace a caller's ssl object.
  // Keep all TLS policy in the explicit, verified configuration instead.
  for (const name of url.searchParams.keys()) {
    if (/^ssl/i.test(name)) throw new HostedConfigurationError('HOSTED_TLS_REQUIRED');
  }
  if (url.searchParams.size !== 0) throw new HostedConfigurationError('HOSTED_DATABASE_INVALID');
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    decodeURIComponent(url.pathname);
  } catch {
    throw new HostedConfigurationError('HOSTED_DATABASE_INVALID');
  }
  const namespace = env['VICT_STORAGE_NAMESPACE'];
  if (!namespace || !/^[a-z][a-z0-9_]{0,47}$/.test(namespace)) {
    throw new HostedConfigurationError('HOSTED_NAMESPACE_INVALID');
  }
  const poolMax = integer(env['VICT_POOL_MAX'], 2, 1, 10, 'HOSTED_POOL_INVALID');
  const workMs = integer(env['VICT_WORK_MS'], 45_000, 10, 240_000, 'HOSTED_BUDGET_INVALID');
  const settlementMs = integer(
    env['VICT_SETTLEMENT_MS'],
    10_000,
    10,
    30_000,
    'HOSTED_BUDGET_INVALID',
  );
  const ca = env['VICT_DATABASE_CA_PEM'];
  return Object.freeze({
    connectionString,
    namespace,
    poolMax,
    tls: Object.freeze(ca ? { ca } : {}),
    workMs,
    settlementMs,
  });
}
