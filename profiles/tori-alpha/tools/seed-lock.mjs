import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const rows=['dependencies','optionalDependencies','peerDependencies'];
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const local=x=>x?.link||!x?.resolved||!/^https:\/\/registry\.npmjs\.org\//.test(x.resolved)||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(x?.integrity??'');
const packageAt=(root,key,name)=>{for(let k=key;;){
 const where=(k?k+'/':'')+'node_modules/'+name;const row=root[where];
 if(row)return row.link?row.resolved:where;
 if(!k)return undefined;
 const last=k.lastIndexOf('/node_modules/');k=last<0?'':k.slice(0,last);
}};
function closure(packages,start){
 const seen=new Set(start), queue=[...start];
 for(const k of queue)for(const name of new Set(rows.flatMap(field=>Object.keys(packages[k]?.[field]??{})))){
   const r=packageAt(packages,k,name);
   if(r&&!seen.has(r)){seen.add(r);queue.push(r);}
 }
 return seen;
}
const strictRoots={'svelte':'5.57.0','vite':'6.4.3','vitest':'4.1.11',jose:'6.2.11'};
export function seed(candidate,canonical,tori){
 for(const l of [candidate,canonical,tori])assert.equal(l.lockfileVersion,3);
 assert.equal(candidate.packages[''].workspaces.length,15);
 const clone=structuredClone(candidate), c=clone.packages, t=tori.packages, v=canonical.packages, used=closure(t,['']);
 const changes=[], holds=[];
 const root=c[''], explicit={...root.dependencies,...root.devDependencies,...root.optionalDependencies};
 for(const [p,row] of Object.entries(c)){
   if(!p.startsWith('node_modules/')||local(row))continue;
   const a=used.has(p)&&t[p]&&!local(t[p])?{row:t[p],lane:'accepted-tori-runtime'}:v[p]&&!local(v[p])?{row:v[p],lane:'canonical-vict'}:undefined;
   if(!a)continue;
   const n=p.slice(p.lastIndexOf('node_modules/')+'node_modules/'.length);
   if(p==='node_modules/'+n&&explicit[n]&&a.row.version!==strictRoots[n]&&/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(explicit[n])&&a.row.version!==explicit[n]){
     holds.push([p,'different explicit projected root dependency',row.version,a.row.version]);continue;
   }
   if(a.row.version===row.version&&a.row.integrity===row.integrity)continue;
   if(a.row.version===row.version&&a.row.integrity!==row.integrity){
     holds.push([p,'same version with different authorized integrity requires disposition',row.integrity,a.row.integrity]);continue;
   }
   const restore={...a.row};
   for(const flag of ['dev','optional','devOptional','peer','inBundle'])if(Object.hasOwn(row,flag))restore[flag]=row[flag];else delete restore[flag];
   c[p]=restore;
   changes.push([p,row.version,a.row.version,a.lane]);
 }
 for(const [p,baseline] of Object.entries(candidate.packages))if(local(baseline))assert.deepEqual(c[p],baseline,p+' local artifact/link must remain unchanged');
 for(const [n,version] of Object.entries(strictRoots)) if(c['node_modules/'+n]?.version!==version) holds.push([n,'exact root desired; update projected manifest before re-solving',c['node_modules/'+n]?.version,version]);
 return {lock:clone,receipt:{schema:'vict.r0.lock-preferences@1',warning:'Provisional seed, not an accepted lock; npm resolver and clean ci must verify all edges.',acceptedToriResolutionPaths:used.size,seededChanges:changes,holds}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [candidate,canonical,tori,out]=process.argv.slice(2);
 if(!out)throw Error('usage: node seed-lock.mjs <candidate-lock> <canonical-lock> <accepted-Tori-lock> <new-provisional-lock>');
 const x=seed(read(candidate),read(canonical),read(tori)),text=JSON.stringify(x.lock,null,2)+'\n';
 fs.writeFileSync(out,text,{flag:'wx'});
 console.log(JSON.stringify({...x.receipt,seedSha256:createHash('sha256').update(text).digest('hex')},null,2));
}
