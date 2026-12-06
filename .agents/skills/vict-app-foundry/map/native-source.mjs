export function nativeEndpoint(value) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/__governed\/description$/.test(value ?? ''))
    throw new Error(
      'Expected http://127.0.0.1:PORT/__governed/description without credentials, query, or fragment.',
    );
  return new URL(value);
}
export async function readNative(url, capacity) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(2500),
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
  });
  if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel();
    throw new Error('Native description did not return JSON.');
  }
  let total = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > capacity) throw new Error('Native description too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
export function assessNative(snapshot, now = Date.now(), maxAge = 15000) {
  if (snapshot?.freshness === 'stale') return 'stale';
  const observed = Date.parse(snapshot?.observedAt);
  if (!Number.isFinite(observed) || observed > now + 2000) return 'unknown';
  if (now - observed > maxAge) return 'stale';
  const version = (v) => typeof v === 'string' && /^v[1-9][0-9]*_[a-z0-9]+$/i.test(v);
  const pointer =
    snapshot?.origin === 'installed' &&
    version(snapshot.appVersion) &&
    version(snapshot.releaseVersion) &&
    typeof snapshot.deploymentRef === 'string' &&
    !!snapshot.deploymentRef.trim();
  return snapshot?.freshness === 'current' && pointer ? 'observed-current' : 'unknown';
}
