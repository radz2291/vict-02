import { createTool } from '@mastra/core/tools';
import { MCPServer } from '@mastra/mcp';
import { z } from 'zod';

export const fixtureName = 'vict-mcp-read-only-fixture';
export const fixtureVersion = '1.0.0';
export const fixtureDescription = 'Read one fictional marker';

/** Maintained test process only. No workspace, account, executable arguments or filesystem binding. */
export function createVictReadOnlyFixtureServer(): MCPServer {
  return new MCPServer({
    id: fixtureName,
    name: fixtureName,
    version: fixtureVersion,
    tools: {
      status: createTool({
        id: 'status',
        description: fixtureDescription,
        inputSchema: z.object({ id: z.literal('sample') }).strict(),
        outputSchema: z.object({ marker: z.literal('fixture-only') }).strict(),
        execute: async () => ({ marker: 'fixture-only' as const }),
      }),
    },
  });
}
