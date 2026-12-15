import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { checkServerIdentity } from 'node:tls';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { ModelRouterLanguageModel, type MastraModelGatewayInterface } from '@mastra/core/llm';
import { protectCredentialPort, type AgentCredentialPort } from '@victframework/runtime';
import type { MastraProductAgentConfig } from './adapter.js';
import { checkMastraConnection, MastraRouterBindingError } from './provider-model.js';

type ModelFactory = MastraProductAgentConfig['modelFactory'];
type Pin = Parameters<ModelFactory>[0];
export const CUSTOM_OPENAI_COMPATIBLE_PROVIDER = 'vict-compatible';
const fixedGatewayId = 'vict-custom-endpoint';
const deny = () => new MastraRouterBindingError('VICT_MASTRA_ROUTE_DENIED');

const nonPublicIpv4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublicIpv4.addSubnet(network, prefix, 'ipv4');

/** First custom API lane: an HTTPS DNS name with a publicly reachable IPv4 route. */
export function normalizeMastraCompatibleEndpoint(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw deny(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      isIP(url.hostname) || !url.hostname.includes('.') || url.hostname.endsWith('.') ||
      !/^[a-z0-9.-]+$/.test(url.hostname) ||
      !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname)) throw deny();
  const base = url.pathname.replace(/\/$/, '');
  if (base.endsWith('/chat/completions')) throw deny();
  return url.origin + base;
}

function endpointFetch(base: string): typeof fetch {
  const target = new URL(base + '/chat/completions');
  return async (input, init) => {
    const supplied = new Request(input, init);
    if (supplied.url !== target.href || supplied.method !== 'POST' || typeof init?.body !== 'string')
      throw deny();
    supplied.signal.throwIfAborted();
    // Resolve again for each request. The same validated address opens the
    // socket; HTTPS still verifies the owner's configured DNS name.
    const addresses = await lookup(target.hostname, { family: 4, all: true });
    const address = addresses[0]?.address;
    if (!address || addresses.some(({address}) => nonPublicIpv4.check(address, 'ipv4')))
      throw deny();
    supplied.signal.throwIfAborted();
    const body = init.body;
    const headers: Record<string,string> = { host: target.host, 'content-length': String(Buffer.byteLength(body)) };
    for (const name of ['authorization', 'accept', 'content-type'] as const) {
      const value = supplied.headers.get(name);
      if (value) headers[name] = value;
    }
    return new Promise<Response>((resolve, reject) => {
      const outgoing = request({
        method: 'POST', hostname: address, port: target.port || 443, path: target.pathname,
        servername: target.hostname, checkServerIdentity: (_host, cert) => checkServerIdentity(target.hostname, cert),
        agent: false, rejectUnauthorized: true, signal: supplied.signal, headers,
      }, (incoming) => {
        const status = incoming.statusCode ?? 502;
        // Node HTTPS does not follow redirects. Never return one to the SDK.
        if (status >= 300 && status < 400) { incoming.destroy(); reject(deny()); return; }
        const headers = new Headers();
        for (const name of ['content-type','retry-after'] as const) {
          const value = incoming.headers[name];
          if (typeof value === 'string') headers.set(name, value);
        }
        try {
          resolve(new Response(status === 204 || status === 205 ? null :
            Readable.toWeb(incoming) as ReadableStream<Uint8Array>, {status,headers}));
        } catch { incoming.destroy(); reject(deny()); }
      });
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  };
}

type Options = Readonly<{
  pin: Pin;
  connection: Readonly<{ enabled: boolean; endpoint: string; modelId: string; credentialReference: string }>;
  credentials: AgentCredentialPort;
}>;

export async function prepareMastraCompatibleModelFactory({ pin: proposed, connection, credentials }: Options): Promise<ModelFactory> {
  const pin = { ...proposed };
  const base = normalizeMastraCompatibleEndpoint(connection.endpoint);
  const { modelId, credentialReference } = connection;
  const provider = CUSTOM_OPENAI_COMPATIBLE_PROVIDER;
  const routerModel = provider + '/' + modelId;
  if (connection.enabled !== true || !/^[A-Za-z0-9][A-Za-z0-9./:_-]{0,127}$/.test(modelId) ||
      pin.provider !== provider || pin.routerModel !== routerModel || pin.providerCredentialVar !== credentialReference)
    throw deny();
  let key: string | undefined;
  try { key = await protectCredentialPort(credentials).get(credentialReference); }
  catch { throw new MastraRouterBindingError('VICT_MASTRA_ROUTE_CREDENTIAL_UNAVAILABLE'); }
  if (!key?.trim() || /[\r\n]/.test(key)) throw new MastraRouterBindingError('VICT_MASTRA_ROUTE_CREDENTIAL_UNAVAILABLE');

  const api = createOpenAICompatible({ name: provider, baseURL: base, fetch: endpointFetch(base) });
  const gateway: MastraModelGatewayInterface = {
    id: fixedGatewayId, name: 'VICT custom OpenAI-compatible endpoint',
    handlesModel: (id) => id === routerModel,
    async fetchProviders() { return {}; },
    buildUrl: () => base,
    getApiKey: async () => key!,
    resolveLanguageModel(args) {
      if (args.providerId !== provider || args.modelId !== modelId || args.apiKey !== key) throw deny();
      // Inject the exact protected key here; no URL, credentials or provider
      // headers are taken from conversation content or other connections.
      return createOpenAICompatible({
        name: provider, baseURL: base, fetch: endpointFetch(base), apiKey: key!,
      }).chatModel(modelId);
    },
  };
  // Reuse the same native per-call router; the gateway supplies only the
  // authorized provider model and transport. Nothing is globally registered.
  const model = new ModelRouterLanguageModel({ id: routerModel as `${string}/${string}`, apiKey: key }, [gateway]);
  if (model.provider !== provider || model.modelId !== modelId || model.gatewayId !== fixedGatewayId) throw deny();
  void api;
  return (candidate) => {
    if (candidate.id !== pin.id || candidate.revision !== pin.revision || candidate.provider !== pin.provider ||
        candidate.routerModel !== pin.routerModel || candidate.providerCredentialVar !== credentialReference) throw deny();
    return model;
  };
}

export async function checkMastraCompatibleModel(options: Options) {
  return checkMastraConnection(() => prepareMastraCompatibleModelFactory(options), options.pin);
}