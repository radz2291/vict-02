import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir, cp, lstat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, resolve, relative, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo=resolve(process.argv[2]),app=resolve(process.argv[3]);
const { init, parse } = await import(pathToFileURL(resolve(repo,'node_modules/es-module-lexer/dist/lexer.js')).href);
await init;
const modules=join(repo,'node_modules'), runtime=join(app,'dist');
const lockBytes=await readFile(join(repo,'package-lock.json'));
const locked=JSON.parse(lockBytes).packages;
const seen=new Map();
const locate=async(name,from)=>{
  for(let dir=from;dir===repo||dir.startsWith(repo+sep);dir=dirname(dir)){
    const candidate=join(dir,'node_modules',name);
    const status=await lstat(candidate).catch(()=>undefined);
    if(!status)continue;
    if(status.isSymbolicLink())throw Error('Unexpected workspace link: '+name);
    if(status.isDirectory())return candidate;
  }
};
const specs=[];
for(const file of await readdir(runtime)){
  if(!file.endsWith('.mjs'))continue;
  const imports=parse(await readFile(join(runtime,file),'utf8'))[0];
  for(const {n} of imports) if(n && !n.startsWith('.') && !isBuiltin(n)) specs.push(n.split('/').slice(0,n.startsWith('@')?2:1).join('/'));
}
const roots=[...new Set(specs)].sort();
const all=new Map();
for(const name of roots)all.set(name,await locate(name,repo));
async function collect(name,source){
  if(!source)throw Error('Required runtime dependency unavailable: '+name);
  if(seen.has(source))return;
  const metadata=JSON.parse(await readFile(join(source,'package.json'),'utf8'));
  const lockPath=relative(repo,source);
  if(locked[lockPath]?.version !== metadata.version)throw Error('Runtime dependency does not match lock: '+lockPath);
  seen.set(source,{name:metadata.name,version:metadata.version,integrity:locked[lockPath].integrity});
  const target=join(app,relative(repo,source));
  await mkdir(dirname(target),{recursive:true});
  await cp(source,target,{recursive:true,filter:file=>!relative(source,file).split(sep).includes('node_modules')});
  const required=new Set(Object.keys(metadata.dependencies??{}));
  const optional=new Set(Object.keys(metadata.optionalDependencies??{}));
  for(const p of Object.keys(metadata.peerDependencies??{})){
    if(metadata.peerDependenciesMeta?.[p]?.optional)optional.add(p); else required.add(p);
  }
  for(const dependency of [...new Set([...required,...optional])]){
    // Retain every already installed optional runtime provider, including the installed native ABI.
    const path=await locate(dependency,source);
    if(path)await collect(dependency,path);
    else if(!optional.has(dependency))throw Error('Broken locked dependency '+name+' -> '+dependency);
  }
}
for(const [name,source] of all)await collect(name,source);
const dependencies={};
for(const [source,{name,version}] of seen){
  if(source===join(modules,name))dependencies[name]=version;
}
await writeFile(join(app,'package.json'),JSON.stringify({
  name:'vict-cf03-app-map-proof',version:'0.0.0',private:true,type:'module',
  bin:{'vict-cf03-app-map':'dist/start.mjs'},files:['dist'],
  engines:{node:'>=24 <25'},dependencies,bundleDependencies:Object.keys(dependencies).sort(),
},null,2)+'\n');
await writeFile(join(runtime,'start.mjs'),'#!/usr/bin/env node\nimport "./server.mjs";\n',{mode:0o755});
const hash=a=>createHash('sha256').update(a).digest('hex');
await writeFile(join(dirname(app),'runtime-manifest.json'),JSON.stringify({
  qualification:'Linux x64, Node 24, exact local browser/server bundle; not a public framework package set.',
  packageLockSha256:hash(lockBytes),roots,
  packages:[...seen].map(([source,pkg])=>({path:relative(repo,source),...pkg})).sort((a,b)=>a.path.localeCompare(b.path))
},null,2)+'\n');
