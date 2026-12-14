#!/usr/bin/env node
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const hash=b=>createHash('sha256').update(b).digest('hex');
const git=(root,args,input)=>execFileSync('git',['-C',root,...args],{input,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']});
const str=(root,args)=>git(root,args).toString().trim();
const sha=/^[0-9a-f]{40}$/;
const sha256=/^[0-9a-f]{64}$/;
const selection=new Set(['contracts','ui','sdk','application','kernel','appdata-sqlite','runtime','scaffolder','ui-svelte','control','store-sqlite','ui-ai-svelte','mastra','server','store-postgres']);
const sourcePath=/^packages\/[A-Za-z0-9_-]+\/[A-Za-z0-9_./@-]+$/;
const trackedProfilePath=/^profiles\/tori-alpha\/[A-Za-z0-9_-]+\.(?:json|patch)$/;
function notNested(a,b){const d=path.relative(a,b);return d==='..'||d.startsWith('..'+path.sep)||path.isAbsolute(d);}
function assertClean(root,expected){
 assert.equal(str(root,['rev-parse','--show-prefix']),'','supply checkout root');
 assert.equal(str(root,['rev-parse','HEAD']),expected,'checkout is not at the exact explicitly selected source');
 assert.equal(str(root,['status','--porcelain=v1','--untracked-files=all']),'','checkout not clean');
}
function readTracked(root,commit,rel){
 assert.match(rel,trackedProfilePath,'profile material must be tracked under profiles/tori-alpha');
 const joined=path.join(root,rel);const real=fs.realpathSync(joined);
 assert.equal(real,joined,'aliased profile file not allowed');
 const bytes=fs.readFileSync(real);assert.deepEqual(bytes,git(root,['show',commit+':'+rel]),rel+' content differs from tracked blob');
 return bytes;
}
function patchPaths(root,bytes){
 const body=bytes.toString('utf8');
 assert.deepEqual(Buffer.from(body,'utf8'),bytes,'non-text patch');
 assert.doesNotMatch(body,/^(?:GIT binary patch|Binary files |rename (?:from|to) |copy (?:from|to) |(?:new|deleted) file mode (?!100644$)|(?:old|new) mode )/m,'binary, rename or alternate file mode');
 const fields=git(root,['apply','--numstat','-z','-'],bytes).toString().split('\0').filter(Boolean);
 const files=fields.map(x=>{const m=x.match(/^[0-9]+\t[0-9]+\t(.+)$/);assert.ok(m,'non-portable patch entry');const name=m[1];
  assert.match(name,sourcePath,'patch must be package source only');
  assert.ok(selection.has(name.split('/')[1]),'package is outside the reviewed Tori profile '+name);
  assert.ok(!name.split('/').some(seg=>['','.', '..','ee','dist','node_modules','vendor'].includes(seg)),'blocked profile path '+name);
  assert.ok(/\.(?:ts|mts|tsx|js|mjs|cjs|svelte|css|md|json|yaml|yml|txt)$/.test(name),'not a reviewed source file '+name);
  return name;
 });
 assert.ok(files.length>0&&new Set(files).size===files.length,'empty or duplicate profile paths');
 return files.sort();
}
export function replay({stable,checkout,stableCommit,receiptPath}){
 assert.match(stableCommit,sha);stable=fs.realpathSync(stable);checkout=fs.realpathSync(checkout);
 assert.ok(notNested(stable,checkout)&&notNested(checkout,stable),'checkout must be a separate disposable tree');
 assertClean(stable,stableCommit);assertClean(checkout,stableCommit);
 const receipt=JSON.parse(readTracked(stable,stableCommit,receiptPath));
 assert.equal(receipt.schema,'vict.r0.source-profile@1');
 assert.equal(receipt.profile,'tori-alpha');
 for(const k of ['reviewedStableBase','beforePackageTree','afterPackageTree'])assert.match(receipt[k],sha,k);
 assert.match(receipt.patchSha256,sha256);
 // The initial neutral base can be an ancestor of the profile registration commit;
 // exact package tree pins prevent an unreviewed newer default from being borrowed.
 let ancestor=stableCommit;
 while(ancestor!==receipt.reviewedStableBase){
   // Follow only the reviewed stable/default first-parent chain. This never
   // inspects or silently admits alpha/other secondary merge ancestry.
   const head=git(stable,['cat-file','commit',ancestor]).toString().split('\n\n',1)[0];
   const first=head.split('\n').find(line=>line.startsWith('parent '))?.slice(7);
   assert.match(first??'',sha,'profile baseline not found on the stable first-parent chain');
   assert.notEqual(first,ancestor,'invalid stable parent cycle');
   ancestor=first;
 }
 assert.equal(str(stable,['rev-parse',receipt.reviewedStableBase+':packages']),receipt.beforePackageTree);
 assert.equal(str(stable,['rev-parse',stableCommit+':packages']),receipt.beforePackageTree);
 const patch=readTracked(stable,stableCommit,receipt.patchPath);assert.equal(hash(patch),receipt.patchSha256);
 const files=patchPaths(checkout,patch);
 assert.deepEqual(files,receipt.changedSourcePaths,'tracked touched paths differ from reviewed set');
 const stableLock=str(stable,['rev-parse',stableCommit+':package-lock.json']);
 const reviewedLock=str(stable,['rev-parse',receipt.reviewedStableBase+':package-lock.json']);
 assert.equal(stableLock,reviewedLock,'registration changed stable dependency lock');
 git(checkout,['apply','--index','--check','-'],patch);
 git(checkout,['apply','--index','-'],patch);
 const staged=git(checkout,['diff','--cached','--name-only','-z']).toString().split('\0').filter(Boolean).sort();
 assert.deepEqual(staged,files,'unexpected staged source mutation');
 const tree=str(checkout,['write-tree']);
 assert.equal(str(checkout,['rev-parse',tree+':packages']),receipt.afterPackageTree,'derived package tree mismatch, discard this worktree');
 assert.equal(str(checkout,['rev-parse',tree+':package-lock.json']),stableLock);
 assertClean(stable,stableCommit);
 const manifest=git(checkout,['ls-tree','-z',receipt.reviewedStableBase]).toString().split('\0').filter(Boolean);
 const packagesIndex=manifest.findIndex(x=>x.endsWith('\tpackages'));
 assert.ok(packagesIndex>=0);
 manifest[packagesIndex]='040000 tree '+receipt.afterPackageTree+'\tpackages';
 const seedTree=git(checkout,['mktree','-z'],Buffer.from(manifest.join('\0')+'\0')).toString().trim();
 const seedPaths=git(checkout,['diff-tree','--no-commit-id','--name-only','-r','-z',receipt.reviewedStableBase,seedTree]).toString().split('\0').filter(Boolean).sort();
 assert.deepEqual(seedPaths,files,'deterministic seed altered non-profile source');
 const epoch=Number(str(checkout,['show','-s','--format=%ct',receipt.reviewedStableBase]));
 assert.ok(Number.isSafeInteger(epoch)&&epoch>0);
 const identity={GIT_AUTHOR_NAME:'VICT Source Profile',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'VICT Source Profile',GIT_COMMITTER_EMAIL:'fixture@example.invalid',GIT_AUTHOR_DATE:`@${epoch+1} +0000`,GIT_COMMITTER_DATE:`@${epoch+1} +0000`};
 const patchBlob=str(stable,['rev-parse',stableCommit+':'+receipt.patchPath]);
 const message=`Materialize VICT source profile: tori-alpha\n\nStable-base: ${receipt.reviewedStableBase}\nReviewed-source-patch-blob: ${patchBlob}\nSelected-source-tree: ${receipt.afterPackageTree}\n`;
 const mint=()=>execFileSync('git',['-C',checkout,'-c','commit.gpgsign=false','-c','i18n.commitEncoding=UTF-8','commit-tree',seedTree,'-p',receipt.reviewedStableBase],{input:message,env:{...process.env,...identity}}).toString().trim();
 const seedCommit=mint();assert.equal(seedCommit,mint(),'derived seed not deterministic');
 assert.equal(str(checkout,['rev-parse',seedCommit+'^']),receipt.reviewedStableBase);
 return {schema:'vict.r0.source-profile-replay@1',seedTree,seedCommit,patchBlob,profile:receipt.profile,stableCommit,reviewedStableBase:receipt.reviewedStableBase,
   stableLockBlob:stableLock,sourcePatchSha256:receipt.patchSha256,derivedTree:tree,derivedPackageTree:receipt.afterPackageTree,
   changedSourcePaths:files,projection:'not-run',commit:'deterministic-object-created-not-checked-out'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [stable,checkout,stableCommit,receiptPath]=process.argv.slice(2);
 if(!receiptPath)throw Error('Usage: node replay-source-profile.mjs <stable-repo> <disposable-clone> <exact-stable-sha> <tracked-profile-receipt>');
 console.log(JSON.stringify(replay({stable,checkout,stableCommit,receiptPath}),null,2));
}
