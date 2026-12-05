/**
 * Optional Node binding. Official limits rechecked 2026-11-16; this is not
 * a billing/quota guarantee. Deploy only on an eligible free Hobby project.
 * https://vercel.com/docs/functions/limitations
 * https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing
 */
export const VERCEL_HOBBY_NODE_PROFILE = Object.freeze({
  runtime: 'nodejs' as const,
  maxDurationSeconds: 60,
  workMs: 45_000,
  settlementMs: 10_000,
  responseReserveMs: 5_000,
  poolMax: 2,
  verifiedFluidMaximumDurationSeconds: 300,
  verifiedMaximumMemoryMb: 2048,
  verifiedAt: '2026-11-16',
  cron: Object.freeze({ enabledByDefault: false, minimumIntervalHours: 24, precisionMinutes: 59 }),
});

/** Check environment overrides against this binding's actual 60 second config. */
export function validateVercelNodeBudget(budget: {
  readonly workMs: number;
  readonly settlementMs: number;
}): void {
  if (
    !Number.isSafeInteger(budget.workMs) ||
    budget.workMs < 10 ||
    !Number.isSafeInteger(budget.settlementMs) ||
    budget.settlementMs < 10 ||
    budget.workMs + budget.settlementMs > 55_000
  ) {
    throw new Error('HOSTED_VERCEL_BUDGET_INVALID');
  }
}

/** No cron, provider, cloud resource or domain is provisioned by this config. */
export function createVercelNodeConfiguration(functionGlob = 'api/**/*.ts'): {
  $schema: string;
  functions: Record<string, { maxDuration: number }>;
} {
  if (
    !/^[A-Za-z0-9_./*-]+$/.test(functionGlob) ||
    functionGlob.startsWith('/') ||
    functionGlob.includes('..')
  ) {
    throw new Error('HOSTED_FUNCTION_PATH_INVALID');
  }
  return {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    functions: { [functionGlob]: { maxDuration: 60 } },
  };
}

/** Only a fixed daily schedule is emitted. No high-frequency free cron promise. */
export function createVercelDailyCron(
  path: string,
  hourUtc: number,
  minuteUtc = 0,
): { path: string; schedule: string } {
  if (
    !/^\/[A-Za-z0-9_/-]+$/.test(path) ||
    path.includes('..') ||
    path.includes('//') ||
    !Number.isInteger(hourUtc) ||
    hourUtc < 0 ||
    hourUtc > 23 ||
    !Number.isInteger(minuteUtc) ||
    minuteUtc < 0 ||
    minuteUtc > 59
  ) {
    throw new Error('HOSTED_CRON_INVALID');
  }
  return { path, schedule: `${minuteUtc} ${hourUtc} * * *` };
}
