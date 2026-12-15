import { isDeepStrictEqual } from 'node:util';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { MCPClient, type MastraMCPServerDefinition } from '@mastra/mcp';
import {
  createVictReadOnlyFixtureServer,
  fixtureDescription,
  fixtureName,
  fixtureVersion,
} from './mcp-read-only-fixture-server.js';

/** No API takes a caller-supplied command, path, endpoint, credentials or tool arguments. */
export type VictReadOnlyMcpFixtureTransport = 'stdio' | 'loopback';
export interface VictReadOnlyMcpFixtureObservation {
  readonly transport: VictReadOnlyMcpFixtureTransport;
  readonly tool: 'status';
  readonly protocolVersion: '2026-07-28';
  readonly marker: 'fixture-only';
}

const protocolVersion = '2026-07-28' as const;
const schema = (key: string, value: string) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: { [key]: { type: 'string', const: value } },
  required: [key],
  additionalProperties: false,
});
const exactInput = schema('id', 'sample');
const exactOutput = schema('marker', 'fixture-only');
const refusal = () => new Error('VICT_MCP_READ_ONLY_FIXTURE_REFUSED');
const credentialHeaders = ['authorization', 'proxy-authorization', 'cookie', 'cookie2'] as const;

/** Internal fixture guard; deliberately not re-exported from the package. */
export function createVictFixtureLoopbackFetch(owned: URL): typeof globalThis.fetch {
  const exact = owned.href;
  if (owned.protocol !== 'http:' || owned.hostname !== '127.0.0.1' || !owned.port ||
      owned.pathname !== '/mcp' || owned.search || owned.hash || owned.username || owned.password) throw refusal();
  return async (input, init) => {
    const source = input instanceof Request ? input.url : String(input);
    if (source !== exact || credentialHeaders.some((header) =>
      new Headers(init?.headers).has(header) || (input instanceof Request && input.headers.has(header)))) throw refusal();
    const response = await fetch(input, { ...init, redirect: 'error', credentials: 'omit' });
    if (response.redirected || response.url !== exact || (response.status >= 300 && response.status < 400)) throw refusal();
    return response;
  };
}

async function startLoopback(): Promise<{ server: Server; url: URL }> {
  const peer = createVictReadOnlyFixtureServer();
  const server = createServer((req, res) => {
    const addr = server.address();
    if (!addr || typeof addr === 'string' || req.url !== '/mcp' ||
        req.headers.host !== '127.0.0.1:' + addr.port) {
      res.writeHead(404).end();
      return;
    }
    if (credentialHeaders.some((header) => Object.hasOwn(req.headers, header))) {
      res.writeHead(403).end();
      return;
    }
    void peer.startHTTP({ url: new URL('http://127.0.0.1:' + addr.port + '/mcp'), httpPath: '/mcp', req, res })
      .catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string' || addr.address !== '127.0.0.1') {
    server.close();
    throw refusal();
  }
  return { server, url: new URL('http://127.0.0.1:' + addr.port + '/mcp') };
}

/**
 * Low-level dependency qualification only, not an installed capability, agent grant,
 * provider integration, or general MCP transport. The process and endpoint are ours.
 */
export async function probeVictReadOnlyMcpFixture(
  transport: VictReadOnlyMcpFixtureTransport,
): Promise<VictReadOnlyMcpFixtureObservation> {
  if (transport !== 'stdio' && transport !== 'loopback') throw refusal();
  const bound = transport === 'loopback' ? await startLoopback() : undefined;
  let client: MCPClient | undefined;
  try {
    const config: MastraMCPServerDefinition = bound
      ? { url: bound.url, allowedHosts: [bound.url.host], fetch: createVictFixtureLoopbackFetch(bound.url), protocolVersion }
      : {
          command: process.execPath,
          args: [fileURLToPath(new URL('./mcp-read-only-fixture-stdio.js', import.meta.url))],
          env: {},
          inheritDefaultEnv: false,
          protocolVersion,
        };
    client = new MCPClient({ servers: { [transport]: config }, timeout: 5000, registerProcessHooks: false });
    const { definitions, errors, errorDetails } = await client.listToolDefinitionsWithErrors({ serverNames: [transport] });
    const tool = definitions[transport]?.status;
    if (
      Object.keys(errors).length || Object.keys(errorDetails).length ||
      !isDeepStrictEqual(Object.keys(definitions), [transport]) ||
      !isDeepStrictEqual(Object.keys(definitions[transport] ?? {}), ['status']) ||
      client.getServerProtocolVersions()[transport] !== protocolVersion ||
      client.getServerInfo()[transport]?.name !== fixtureName ||
      client.getServerInfo()[transport]?.version !== fixtureVersion ||
      !tool || tool.name !== 'status' || tool.description !== fixtureDescription ||
      tool.server.name !== transport || tool.server.version !== fixtureVersion ||
      tool._meta !== undefined || tool.annotations !== undefined ||
      !isDeepStrictEqual(tool.inputSchema, exactInput) || !isDeepStrictEqual(tool.outputSchema, exactOutput)
    ) throw refusal();
    const read = await client.toolFromDefinition({ serverName: transport, definition: tool });
    if (!read.execute || client.getServerProtocolVersions()[transport] !== protocolVersion) throw refusal();
    const result = await read.execute({ id: 'sample' });
    if (!isDeepStrictEqual(result, { marker: 'fixture-only' }) ||
        client.getServerProtocolVersions()[transport] !== protocolVersion) throw refusal();
    return Object.freeze({ transport, tool: 'status', protocolVersion, marker: 'fixture-only' });
  } catch {
    throw refusal();
  } finally {
    try {
      await client?.disconnect();
    } finally {
      if (bound) {
        bound.server.closeAllConnections();
        await new Promise<void>((resolve) => bound.server.close(() => resolve()));
      }
    }
  }
}
