import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {inventory} from './pack.mjs';
export const selection=['contracts','ui','sdk','application','kernel','appdata-sqlite','runtime','scaffolder','ui-svelte','control','store-sqlite','ui-ai-svelte','mastra','server','store-postgres'].map(x=>'packages/'+x);
export const frozen={'@mastra/core':'1.88.0-alpha.10','@mastra/memory':'1.43.0-alpha.7.r0.4','@mastra/libsql':'1.34.0-alpha.5.r0.2','@mastra/schema-compat':'1.4.3-alpha.0',runed:'0.37.1-r0.1'};
export const registryCore=Object.freeze({"name":"@mastra/core","version":"1.88.0-alpha.10","url":"https://registry.npmjs.org/@mastra/core/-/core-1.88.0-alpha.10.tgz","integrity":"sha512-HKPV/Aa/lMP74o8F0xRYpfilF/CtPibtYPJXy5lXlA7pE8hiD9CU/XeJs7WTKvtKgYyTWOLir7XlRAf2/FpXXA==","sha256":"5d6353606fa27c379b2f37ea7b3a8d15ae8f28470ad394f0f4e271baf57dfd7c"});
const stable={'@mastra/observability':'1.17.5','@mastra/pg':'1.22.3',pg:'8.22.0'};
const groups=['dependencies','devDependencies','optionalDependencies','peerDependencies'];
const digest=(bytes,algorithm,encoding)=>createHash(algorithm).update(bytes).digest(encoding);
const parse=(file)=>JSON.parse(fs.readFileSync(file,'utf8'));
const encode=(obj)=>JSON.stringify(obj,null,2)+'\n';
const nameOf=p=>'@victframework/'+p.split('/').at(-1);
const location=(base,file)=>{
 assert.match(file,/^\.r0-inputs\/[A-Za-z0-9_.-]+[.]tgz$/);
 const r=fs.realpathSync(path.join(base,file)), rel=path.relative(base,r);
 assert.ok(rel&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep),'artifact outside disposable clone');
 return r;
};
function attest(clone,artifactManifest){
 assert.deepEqual(Object.keys(artifactManifest).sort(),Object.keys(frozen).sort(),'unexpected artifact membership');
 const items={};
 for(const [name,version] of Object.entries(frozen)){
   const a=artifactManifest[name];
   if(name===registryCore.name){assert.deepEqual(a,registryCore,'official Core registry tuple mismatch');items[name]={...a};continue;}
   const file=location(clone,a.path),bytes=fs.readFileSync(file);
   assert.equal(a.version,version);assert.equal(digest(bytes,'sha256','hex'),a.sha256);
   assert.equal('sha512-'+digest(bytes,'sha512','base64'),a.integrity);
   const m=inventory(bytes).find(x=>x.manifest).manifest;assert.equal(m.name,name);assert.equal(m.version,version);
   for(const field of groups) for(const [dep,spec] of Object.entries(m[field]??{})) assert.ok(!/^(catalog|workspace|file|link):/.test(spec),name+' nonportable '+field+' '+dep);
   items[name]={...a};
 }
 return items;
}
export function plan(root,workspaces,artifacts,release){
 assert.match(release,/^\d+\.\d+\.\d+-r0\.alpha\.[a-z0-9]{8,40}$/);
 assert.deepEqual(Object.keys(workspaces).sort(),selection.slice().sort());
 const names=new Set(selection.map(nameOf)), files={};
 for(const dir of selection){
   const m=structuredClone(workspaces[dir]);assert.equal(m.name,nameOf(dir));m.version=release;
   for(const group of groups)for(const [dep,decl] of Object.entries(m[group]??{})){
     if(dep.startsWith('@victframework/')){assert.ok(names.has(dep),m.name+' missing profile dependency '+dep);m[group][dep]=release;}
     else if(Object.hasOwn(frozen,dep)||Object.hasOwn(stable,dep)){
       if(group==='peerDependencies')assert.ok(!/^(file|workspace|catalog):/.test(decl),m.name+' unportable peer '+dep);
       else m[group][dep]=frozen[dep]??stable[dep];
     }
   }
   files[dir+'/package.json']=m;
 }
 const adapter=files['packages/mastra/package.json'].dependencies;
 for(const k of [...Object.keys(frozen).filter(x=>x!=='runed'),...Object.keys(stable)])assert.equal(adapter[k],frozen[k]??stable[k],k+' missing or unpinned adapter dependency');
 assert.equal(files['packages/ui-ai-svelte/package.json'].dependencies.runed,frozen.runed);
 const m=structuredClone(root);m.workspaces=selection.slice();
 m.dependencies={...(root.dependencies??{}),...Object.fromEntries(Object.entries(artifacts).map(([k,a])=>[k,k===registryCore.name?registryCore.version:'file:'+a.path])),...stable};
 m.devDependencies={...m.devDependencies,svelte:'5.57.0',vite:'6.4.3',vitest:'4.1.11',zod:'3.25.76'};
 m.overrides={...Object.fromEntries(Object.keys(stable).filter(x=>x.startsWith('@mastra/')).map(x=>[x,{'@mastra/core':frozen['@mastra/core']}])),
   '@shadcn-svelte/primitives':{'runed@^0.37.1':frozen.runed}};
 files['package.json']=m;
 return files;
}
export function emit({canonical,clone,commit,releaseVersion,artifactManifest,versionSeedCommit=commit}){
 canonical=fs.realpathSync(canonical);clone=fs.realpathSync(clone);
 assert.notEqual(canonical,clone,'projection must never alter canonical checkout');
 for(const [a,b] of [[canonical,clone],[clone,canonical]]){
   const r=path.relative(a,b);
   assert.ok(path.isAbsolute(r)||r==='..'||r.startsWith('..'+path.sep),'canonical and clone must be disjoint');
 }
 assert.match(commit,/^[0-9a-f]{40}$/);
 assert.match(versionSeedCommit,/^[0-9a-f]{40}$/);
 assert.ok(versionSeedCommit.startsWith(releaseVersion.split('.').at(-1)),'alpha identity seed must match an explicit canonical ancestor');
 const git=(dir,...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
 for(const dir of [canonical,clone]){
   assert.equal(git(dir,'rev-parse','--show-prefix'),'','source/clone must be repo root');
   assert.equal(git(dir,'rev-parse','HEAD'),commit);assert.equal(git(dir,'status','--porcelain'),'','source and clone must be clean');
 }
 git(canonical,'merge-base','--is-ancestor',versionSeedCommit,commit);
 const items=attest(clone,artifactManifest);
 const files=plan(parse(path.join(canonical,'package.json')),Object.fromEntries(selection.map(dir=>[dir,parse(path.join(canonical,dir,'package.json'))])),items,releaseVersion);
 const checks={};for(const [p,m] of Object.entries(files)){
   const target=path.join(clone,p);
   assert.equal(path.relative(clone,fs.realpathSync(target)).split(path.sep).join('/'),p,'manifest target is aliased or relocated');
   checks[p]=digest(encode(m),'sha256','hex');
 }
 for(const [p,m] of Object.entries(files))fs.writeFileSync(path.join(clone,p),encode(m));
 return {schema:'vict.r0.alpha-projection@1',sourceCommit:commit,versionSeedCommit,releaseVersion,selectedWorkspaces:selection,fullWorkspaceCount:selection.length,artifactInputs:items,projectedManifestSha256:checks};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [canonical,clone,commit,releaseVersion,manifest,versionSeedCommit]=process.argv.slice(2);
 if(!manifest)throw Error('usage: node project-alpha.mjs <clean-canonical> <clean-disposable-clone> <canonical-SHA> <version> <artifacts.json> [version-seed-commit]');
 console.log(JSON.stringify(emit({canonical,clone,commit,releaseVersion,artifactManifest:parse(manifest),versionSeedCommit}),null,2));
}
