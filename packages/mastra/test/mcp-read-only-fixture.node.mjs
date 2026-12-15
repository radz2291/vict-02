import assert from 'node:assert/strict';
import test from 'node:test';
import { MCPClient } from '@mastra/mcp';
import * as adapter from '../dist/index.js';
import { createVictFixtureLoopbackFetch } from '../dist/mcp-read-only-fixture.js';
const { probeVictReadOnlyMcpFixture } = adapter;
const denied = /^Error: VICT_MCP_READ_ONLY_FIXTURE_REFUSED$/;

test('the compiled package exports a fixed probe, not raw MCP client authority', async () => {
  assert(!Object.hasOwn(adapter, 'MCPClient'));
  assert(!Object.hasOwn(adapter, 'createVictReadOnlyFixtureServer'));
  assert(!Object.hasOwn(adapter, 'createVictFixtureLoopbackFetch'));
  await assert.rejects(probeVictReadOnlyMcpFixture({ command: 'arbitrary', args: ['unexpected'] }), denied);
  await assert.rejects(probeVictReadOnlyMcpFixture('http://non-loopback.invalid'), denied);
});
test('official fixed stdio and loopback fixtures each negotiate the exact public protocol and read ONLY their marker', async () => {
  for (const transport of ['stdio', 'loopback']) {
    const result = await probeVictReadOnlyMcpFixture(transport);
    assert.deepEqual(result, { transport, tool: 'status', protocolVersion: '2026-07-28', marker: 'fixture-only' });
    assert(Object.isFrozen(result));
  }
});
test('missing or mismatched negotiated protocol refuses before obtaining an executable tool', async (t) => {
  const prior = MCPClient.prototype.getServerProtocolVersions;
  const phases = [undefined, '2025-11-25'];
  const method=t.mock.method(MCPClient.prototype, 'getServerProtocolVersions', function () {
    const verified=prior.call(this); assert.equal(verified.stdio,'2026-07-28');
    return { stdio: phases[0] };
  });
  const obtain=t.mock.method(MCPClient.prototype,'toolFromDefinition');
  await assert.rejects(probeVictReadOnlyMcpFixture('stdio'), denied);
  phases.shift();
  await assert.rejects(probeVictReadOnlyMcpFixture('stdio'), denied);
  assert.equal(method.mock.callCount(),2);
  assert.equal(obtain.mock.callCount(),0);
});
test('an additional advertised field or a wrong marker cannot pass exact contracts', async (t) => {
  const priorList=MCPClient.prototype.listToolDefinitionsWithErrors;
  const priorTool=MCPClient.prototype.toolFromDefinition;
  let mode='schema';
  t.mock.method(MCPClient.prototype,'listToolDefinitionsWithErrors',async function(...args){
    const listed=await priorList.apply(this,args);
    if(mode==='schema')listed.definitions.stdio.status.inputSchema.additionalProperties=true;
    return listed;
  });
  const get=t.mock.method(MCPClient.prototype,'toolFromDefinition',async function(...args){
    const fixed=await priorTool.apply(this,args);
    return { ...fixed, execute: async () => ({marker:'wrong', extra:'not accepted'}) };
  });
  await assert.rejects(probeVictReadOnlyMcpFixture('stdio'), denied);
  assert.equal(get.mock.callCount(),0);
  mode='result';
  await assert.rejects(probeVictReadOnlyMcpFixture('stdio'), denied);
  assert.equal(get.mock.callCount(),1);
});

test('stdio marker refuses environment inheritance, including a default-allowlisted parent HOME', async () => {
  const saved = { HOME: process.env.HOME, VICT_MCP_FIXTURE_PARENT_SENTINEL: process.env.VICT_MCP_FIXTURE_PARENT_SENTINEL };
  process.env.HOME = 'fictional-home-sentinel';
  process.env.VICT_MCP_FIXTURE_PARENT_SENTINEL = 'fictional-private-sentinel';
  try {
    assert.equal((await probeVictReadOnlyMcpFixture('stdio')).marker,'fixture-only');
  } finally {
    for (const [key,value] of Object.entries(saved)) {
      if (value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
});

test('loopback client refuses credential headers, different origin/port/path, and redirect responses', async (t) => {
  const target=new URL('http://127.0.0.1:32001/mcp');
  let pretendRedirect=false;
  const outbound=t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(String(url),target.href);
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    const response = new Response(null,{status:pretendRedirect?302:200});
    Object.defineProperty(response,'url',{value:target.href});
    return response;
  });
  const restricted=createVictFixtureLoopbackFetch(target);
  for(const url of [target.href+'/extra',target.href+'?fallback=1',target.href+'#fragment',
    'http://127.0.0.1:32002/mcp','http://localhost:32001/mcp','https://127.0.0.1:32001/mcp'])
    await assert.rejects(restricted(url),denied);
  for(const name of ['Authorization','Cookie','Proxy-Authorization','Cookie2']){
    await assert.rejects(restricted(target,{headers:{[name]:'fixture-only'}}),denied);
    await assert.rejects(restricted(new Request(target,{headers:{[name]:'fixture-only'}})),denied);
  }
  assert.equal(outbound.mock.callCount(),0);
  assert.equal((await restricted(target,{redirect:'follow',credentials:'include'})).status,200);
  pretendRedirect=true;
  await assert.rejects(restricted(target),denied);
  assert.equal(outbound.mock.callCount(),2);
});

test('owned fixture listener denies direct authenticated requests and any off-path request', async (t) => {
  const nativeFetch=globalThis.fetch;
  let attempted=false;
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    if(!attempted){
      attempted=true;
      const url=String(input);
      for(const header of ['Authorization','Cookie']){
        const denied=await nativeFetch(url,{headers:{[header]:'fixture-only'},redirect:'error',credentials:'omit'});
        assert.equal(denied.status,403);
        assert.equal(await denied.text(),'');
      }
      const wrong=await nativeFetch(url+'/extra',{redirect:'error',credentials:'omit'});
      assert.equal(wrong.status,404);
      assert.equal(await wrong.text(),'');
    }
    return nativeFetch(input,init);
  });
  assert.equal((await probeVictReadOnlyMcpFixture('loopback')).marker,'fixture-only');
  assert(attempted);
});
