import { randomUUID } from 'node:crypto';
import { expect,it } from 'vitest';
import { projectApplicationDescription } from '@victframework/application';
import { compileProofPlan } from '$lib/application/definition';
import { createProofServer } from '$lib/application/server';

it('captures the actual proof host release and selected activation without running it', async()=>{
  const host=createProofServer();
  const ownScope='local-scope-'+randomUUID();
  const deployment='local-process-'+randomUUID();
  const built=projectApplicationDescription(compileProofPlan());
  let slot:{deploymentRef:string;alias:string;generation:string;appId:string;appVersion:string;releaseVersion:string;structureDigest:string;storeScope:string} | undefined;
  const capture=await host.installDescriptionProbe(async()=>slot,ownScope);
  expect(await capture(built.appId)).toEqual({ok:false,code:'SOURCE_UNAVAILABLE'});
  // Normal host bootstrap: the release binder chooses actual renderer,
  // registry, data adapter and runtime selection before publication to the slot.
  const release=await host.release();
  slot={deploymentRef:deployment,alias:'local-active',generation:deployment,appId:built.appId,
    appVersion:built.snapshot.appVersion,releaseVersion:release.releaseVersion,
    structureDigest:built.structureDigest,storeScope:ownScope};
  const before=await host.runCount();
  const snapshot=await capture(built.appId);
  if(!snapshot.ok)throw Error(snapshot.code);
  expect(snapshot.artifact.snapshot).toMatchObject({origin:'installed',freshness:'current',
    deploymentRef:deployment,releaseVersion:release.releaseVersion});
  expect(snapshot.artifact.snapshot.selections).toEqual([expect.objectContaining({state:'selected',scope:'release-default'})]);
  expect(snapshot.artifact.entities.some(item=>item.kind==='workflow'&&item.localId==='g.proof.summarize')).toBe(true);
  expect(JSON.stringify(snapshot.artifact)).not.toContain(ownScope);
  expect(await host.runCount()).toBe(before);
});
