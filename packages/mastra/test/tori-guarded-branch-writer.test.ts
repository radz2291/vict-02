import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Memory} from '@mastra/memory';
import {expect,it} from 'vitest';
import {createDedicatedMastraStore} from '../src/storage.js';
import {guardedBranchMemoryOptions,isGuardedBranchStore,protectBranchStore} from '../src/branch-store-protection.js';

it('the ordinary protected branch lane never opts into guarded Memory writing',()=>{
  const other={};
  protectBranchStore(other);
  expect(isGuardedBranchStore(other)).toBe(false);
  expect(guardedBranchMemoryOptions(other)).toEqual({});
});

it('fails before opening a guarded database with unqualified upstream Memory',async()=>{
  // This source test is the unchanged installed-version negative control;
  // compiled positive proof belongs to the exact paired upstream artifacts.
  if(Object.getOwnPropertyDescriptor(Memory.prototype,'supportsGuardedConversationTreeWriter'))return;
  const dir=mkdtempSync(join(tmpdir(),'vict-legacy-upstream-writer-denial-'));
  try{
    await expect(createDedicatedMastraStore({ dataDir:dir,experimentalGuardedConversationTree:'initialize-fresh',
      retention:{messagesMaxAgeMs:1000,threadsMaxAgeMs:1000,spansMaxAgeMs:1000}}))
      .rejects.toThrow('VICT_MASTRA_GUARDED_BRANCH_WRITER_UNAVAILABLE');
    expect(existsSync(join(dir,'mastra'))).toBe(false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
