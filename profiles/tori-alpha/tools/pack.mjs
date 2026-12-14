import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,realpathSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve,relative,dirname,basename,isAbsolute,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
export const toriTiers=[['contracts','ui'],['sdk'],['application','kernel'],['appdata-sqlite','runtime','scaffolder','ui-svelte'],['control','store-sqlite','ui-ai-svelte'],['mastra','server']];
export const hostedTiers=[['contracts','ui'],['sdk'],['kernel'],['runtime','store-sqlite','store-postgres'],['control','mastra'],['hosted']];
const hash=(b,alg='sha256',encoding='hex')=>createHash(alg).update(b).digest(encoding);
const json=p=>JSON.parse(readFileSync(p,'utf8'));
const name=p=>'@victframework/'+p;
const has=(where,m)=>assert.ok(where,m);
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const digest=x=>hash(JSON.stringify(canonical(x)));
export function inventory(bytes) {
  const raw=gunzipSync(bytes), members=new Map(), pathKinds=new Map();let override, ended=false;
  assert.ok(raw.length>=1536&&raw.length%512===0,'invalid tar block length');
  const octal=(bytes,label)=>{
    const field=bytes.toString('latin1');assert.match(field,/^ *[0-7]+[ \0]*$/,'invalid tar '+label);
    const v=Number.parseInt(field.trimStart(),8);assert.ok(Number.isSafeInteger(v),'invalid tar '+label+' range');return v;
  };
  const str=b=>b.toString('utf8').replace(/\0.*$/s,'');
  for(let i=0;i+512<=raw.length;) {
    const h=raw.subarray(i,i+512);i+=512;
    if(h.every(x=>x===0)){assert.ok(raw.length-i>=512&&raw.subarray(i).every(x=>x===0),'invalid tar terminal blocks/tail');ended=true;break;}
    const magic=h.subarray(257,265).toString('hex');assert.ok(['7573746172003030','7573746172202000'].includes(magic),'invalid ustar/GNU magic/version');
    const check=octal(h.subarray(148,156),'checksum');let calculated=0;
    for(let j=0;j<512;j++)calculated+=(j>=148&&j<156)?32:h[j];
    assert.equal(check,calculated,'invalid tar header checksum');
    const mode=octal(h.subarray(100,108),'mode'), size=octal(h.subarray(124,136),'size');
    assert.ok(Number.isSafeInteger(size)&&size>=0&&i+Math.ceil(size/512)*512<=raw.length&&mode<=0o7777,'invalid ustar entry');
    const file=str(h.subarray(0,100)), prefix=magic==='7573746172003030'?str(h.subarray(345,500)):'', type=String.fromCharCode(h[156]);
    const next=i+Math.ceil(size/512)*512;
    const content=raw.subarray(i,i+size);assert.ok(raw.subarray(i+size,next).every(x=>x===0),'nonzero tar data padding');i=next;
    if(type==='x'){
      assert.ok(!override,'duplicate pax header');override={};
      for(let j=0;j<content.length;){const sp=content.indexOf(32,j),len=Number(content.subarray(j,sp));assert.ok(sp>j&&Number.isSafeInteger(len)&&len>sp-j+1&&j+len<=content.length&&content[j+len-1]===10,'invalid pax');
        const record=content.subarray(sp+1,j+len-1).toString('utf8'), eq=record.indexOf('=');assert.ok(eq>0,'invalid pax key');
        const key=record.slice(0,eq);assert.ok(['path','mtime','atime','ctime','uid','gid','uname','gname'].includes(key),'unsupported pax key '+key);override[key]=record.slice(eq+1);j+=len;}
      continue;
    }
    const rawPath=override?.path??(prefix?prefix+'/'+file:file);override=undefined;
    const path=type==='5'?rawPath.replace(/\/$/,''):rawPath;
    const parts=path.split('/');
    assert.ok((path.startsWith('package/')||path==='package'&&type==='5')&&!path.includes('\\')&&!parts.some(x=>!x||x==='..'||x==='.'),'invalid package member '+path);
    for(let j=1;j<parts.length;j++){const ancestor=parts.slice(0,j).join('/');assert.notEqual(pathKinds.get(ancestor),'file','file/directory collision '+ancestor);if(!pathKinds.has(ancestor))pathKinds.set(ancestor,'implied-directory');}
    const kind=pathKinds.get(path);
    assert.ok(!kind||(kind==='implied-directory'&&type==='5'),'duplicate/colliding tar member '+path);
    pathKinds.set(path,type==='5'?'directory':'file');
    if(type==='5'){assert.equal(size,0,'directory with nonempty data');continue;}
    assert.ok(type==='0'||type==='\0','unsupported tar entry '+type);
    assert.ok(!members.has(path),'duplicate member '+path);
    members.set(path,{path,mode,bytes:size,sha256:hash(content),...path==='package/package.json'?{manifest:JSON.parse(content.toString())}:{}});
  }
  assert.ok(ended&&!override&&members.has('package/package.json'),'missing tar terminator, PAX target or package manifest');
  return [...members.values()].sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
}
function cmd(file,args,cwd,env,want=true){
  const proc=spawnSync(file,args,{cwd,env,encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024});
  if(proc.status!==0)throw new Error(args.join(' ')+'\n'+(proc.error??proc.stderr??'')+'\n'+proc.stdout);
  if(!want)process.stdout.write(proc.stdout);return proc.stdout.trim();
}
export function resolveInstalledManifest(requireFromWorkspace,key) {
  try {return realpathSync(requireFromWorkspace.resolve(key+'/package.json'));}
  catch {
    let dir=dirname(realpathSync(requireFromWorkspace.resolve(key)));
    for(;;){const manifest=join(dir,'package.json');
      if(existsSync(manifest)&&json(manifest).name===key)return realpathSync(manifest);
      const parent=dirname(dir);if(parent===dir)throw Error('Cannot prove resolved manifest for '+key);dir=parent;}
  }
}
export function produce({root,out,config,npmCli,packOnly=false}){
  root=realpathSync(root);out=resolve(out);out=join(realpathSync(dirname(out)),basename(out));
  const rel=relative(root,out);has(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel),'artifact output must be outside checkout');
  has(config.profile==='tori-alpha'||config.profile==='hosted-stable','unknown profile');
  const listed=(config.profile==='tori-alpha'?toriTiers:hostedTiers).flat(),tiers=config.profile==='tori-alpha'?toriTiers:hostedTiers;
  const git=(...args)=>cmd('git',args,root,process.env);
  const exact=git('rev-parse','HEAD');assert.equal(exact,config.sourceCommit);has(!git('status','--porcelain'),'source not clean');
  const lock=readFileSync(join(root,'package-lock.json'));assert.equal(hash(lock),config.lockSha256);const locks=JSON.parse(lock).packages;has(locks,'missing lock package inventory');
  assert.equal(process.version,config.node);
  const nativeEnvKeys=/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|OS|PROCESSOR_ARCHITECTURE|LANG|LC_ALL)$/i;
  has(!existsSync(out),'artifact output already exists');
  const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>nativeEnvKeys.test(k))),CI:'true',TZ:'UTC',
    npm_config_userconfig:join(out,'.empty-user-npmrc'),npm_config_globalconfig:join(out,'.empty-global-npmrc'),npm_config_ignore_scripts:'true',npm_config_audit:'false',
    npm_config_fund:'false',npm_config_offline:'true',npm_config_update_notifier:'false',npm_config_progress:'false'};
  const npm=(args,want=true)=>cmd(process.execPath,[npmCli,...args],root,env,want);
  assert.equal(npm(['--version']),config.npm);
  assert.match(config.releaseVersion,/^\d+\.\d+\.\d+-r0\.(alpha|hosted)\.[0-9a-f]{8,40}$/);
  assert.equal(config.releaseVersion.split('.')[3],config.profile==='tori-alpha'?'alpha':'hosted');
  const seed=config.releaseVersion.split('.').at(-1);
  has(typeof config.versionSeedCommit==='string'&&/^[a-f0-9]{40}$/.test(config.versionSeedCommit)&&config.versionSeedCommit.startsWith(seed),'invalid version seed');
  git('merge-base','--is-ancestor',config.versionSeedCommit,exact);
  const mastra=json(join(root,'packages','mastra','package.json'));
  const required=config.profile==='hosted-stable'?{'@mastra/core':'1.64.0','@mastra/libsql':'1.22.3','@mastra/pg':'1.22.3','@mastra/memory':'1.28.2'}:{'@mastra/core':'1.88.0-alpha.10','@mastra/libsql':'1.34.0-alpha.5.r0.2','@mastra/memory':'1.43.0-alpha.7.r0.4','@mastra/schema-compat':'1.4.3-alpha.0','@mastra/observability':'1.17.5','@mastra/pg':'1.22.3',pg:'8.22.0'};
  if(config.profile==='tori-alpha'){
    const key='@mastra/core', row=locks['node_modules/'+key], direct=locks['']?.dependencies?.[key];
    assert.equal(direct,'1.88.0-alpha.10','alpha Core must be a registry semver dependency');
    assert.equal(row?.resolved,'https://registry.npmjs.org/@mastra/core/-/core-1.88.0-alpha.10.tgz','alpha Core registry origin');
    assert.equal(row?.integrity,'sha512-HKPV/Aa/lMP74o8F0xRYpfilF/CtPibtYPJXy5lXlA7pE8hiD9CU/XeJs7WTKvtKgYyTWOLir7XlRAf2/FpXXA==','alpha Core registry integrity');
    assert.deepEqual(Object.keys(locks).filter(p=>p==='node_modules/'+key||p.endsWith('/node_modules/'+key)),['node_modules/'+key],'alpha needs one flat Core');
  }
  const acceptedShared={'@mastra/observability':'sha512-V7W+b1YSNtIR6aMlIPL72RInIi1hOV0IfH39i2vYm4Q4sy3BWhpcVDmvvZKmX4VlH82Jmt81UuuYqfPac8UFug==','@mastra/pg':'sha512-NXRAzgSC39F9I7/lHOf6ul/xcaH5+HuQfTxF2Nzoo4nlVl9Agyf0RIDQ+ZPhH617J+NQOI14/fFaiwLzZooOqw=='};
  const requireFromWorkspace=createRequire(join(root,'packages','mastra','package.json'));
  for(const key of Object.keys(mastra.dependencies??{}).filter(k=>k.startsWith('@mastra/')||k==='pg'))assert.ok(Object.hasOwn(required,key)||(config.profile==='hosted-stable'&&['@mastra/observability','pg'].includes(key)),'undeclared adapter runtime input '+key);
  for(const [key,value] of Object.entries(required)) {
    assert.equal(config.mastra?.[key]?.version,value,key+' lock identity expected');
    has(/^sha512-[A-Za-z0-9+/]{86}==$/.test(config.mastra[key].integrity??''),key+' needs integrity');
    if(config.profile==='tori-alpha'&&acceptedShared[key])assert.equal(config.mastra[key].integrity,acceptedShared[key],key+' prior accepted SRI');
    const installedManifest=realpathSync(join(root,'node_modules',...key.split('/'),'package.json'));
    const inst=json(installedManifest);
    assert.equal(resolveInstalledManifest(requireFromWorkspace,key),installedManifest,key+' resolves outside verified root artifact');
    assert.equal(inst.version,value,key+' installed version');assert.equal(locks['node_modules/'+key]?.version,value,key+' locked version');assert.equal(locks['node_modules/'+key]?.integrity,config.mastra[key].integrity,key+' locked integrity');
    if(key!=='@mastra/schema-compat'||Object.hasOwn(mastra.dependencies??{},key)) {
      const spec=config.mastra[key].specifier??value;
      if(spec!==value){assert.ok(config.profile==='tori-alpha'&&/^file:[^\\\\]+[.]tgz$/.test(spec),key+' unapproved direct dependency locator');
        const file=realpathSync(resolve(root,'packages','mastra',spec.slice(5)));
        const fileRel=relative(root,file);assert.ok(fileRel&&!isAbsolute(fileRel)&&fileRel!=='..'&&!fileRel.startsWith('..'+sep),key+' archive outside source checkout');
        assert.equal('sha512-'+hash(readFileSync(file),'sha512','base64'),config.mastra[key].integrity,key+' direct file archive integrity');}
      assert.equal(mastra.dependencies?.[key],spec,key+' direct manifest drift');
    }
  }
  for(const pack of listed){const part=config.workspaces?.[pack];has(part===('packages/'+pack)||part===('packs/'+pack),'missing exact workspace mapping '+pack);
    const m=json(join(root,part,'package.json'));assert.equal(m.name,name(pack));assert.equal(m.version,config.releaseVersion);
    for(const group of ['dependencies','optionalDependencies','peerDependencies'])for(const [dep,version] of Object.entries(m[group]??{})){
      if(listed.map(name).includes(dep))assert.equal(version,config.releaseVersion,pack+' '+group+' '+dep);
      else {
        assert.ok(!dep.startsWith('@victframework/'),pack+' omitted internal runtime dependency '+dep);
        assert.ok(!String(version).match(/^(?:file|link):.*(?:stage0[124]|node_modules)/),pack+' inherited overlay '+dep);}
    }
  }
  mkdirSync(out,{recursive:false});
  if(!packOnly)for(const tier of tiers)for(const p of tier) npm(['run','build','--workspace',name(p)],false);
  const artifacts=[];
  for(const p of listed){
    const items=JSON.parse(npm(['pack','--json','--ignore-scripts','--workspaces=false','--pack-destination',out,join(root,config.workspaces[p])]));
    assert.equal(items.length,1);const obj=items[0];assert.equal(obj.name,name(p));assert.equal(obj.version,config.releaseVersion);assert.equal(obj.filename, 'victframework-'+p+'-'+config.releaseVersion+'.tgz');
    const bytes=readFileSync(join(out,obj.filename)), integrity='sha512-'+hash(bytes,'sha512','base64');
    assert.equal(obj.integrity,integrity);const members=inventory(bytes);
    const files=new Set(members.map(m=>m.path)), manifest=members.find(m=>m.manifest).manifest;
    const sourceManifest=json(join(root,config.workspaces[p],'package.json'));
    for(const field of ['name','version','dependencies','optionalDependencies','peerDependencies','peerDependenciesMeta'])assert.deepEqual(manifest[field],sourceManifest[field],p+' packed manifest field '+field+' drift');
    const targets=x=>typeof x==='string'?[x]:x&&typeof x==='object'?Object.values(x).flatMap(targets):[];
    for(const target of [...targets(manifest.exports),...['main','module','types','svelte'].flatMap(k=>targets(manifest[k]))]){
      const key='package/'+target.replace(/^\.\//,'');
      if(target.includes('*'))has([...files].some(f=>f.startsWith(key.split('*')[0])&&f.endsWith(key.split('*').at(-1))),p+' empty export '+target);
      else has(files.has(key),p+' missing export '+target);
    }
    if(p==='ui-ai-svelte')for(const path of ['src/index.ts','dist/styles.css','dist/authoring/conversation-metadata.js','LICENSE.upstream'])has(files.has('package/'+path),p+' missing '+path);
    if(p==='ui-svelte')for(const path of ['src/index.ts','src/styles.css','src/catalog/components/authoring.ts','LICENSE.rhea'])has(files.has('package/'+path),p+' missing '+path);
    artifacts.push({name:name(p),filename:obj.filename,sha256:hash(bytes),integrity,memberDigest:digest(members),members});
  }
  has(!git('status','--porcelain'),'pack/build changed checkout source');
  const receipt={schema:'vict.r0.package-set@1',sourceCommit:exact,sourceTree:git('rev-parse','HEAD^{tree}'),lockSha256:hash(lock),node:process.version,npm:config.npm,profile:config.profile,releaseVersion:config.releaseVersion,versionSeedCommit:config.versionSeedCommit,mastra:config.mastra,build:packOnly?'not-run-existing-dist':'script-executed-no-clean-install-claim',setDigest:digest(artifacts.map(({name,memberDigest})=>({name,memberDigest}))),artifacts};
  writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});return receipt;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,out,profile,npmCli,flag]=process.argv.slice(2);
  if(!root||!out||!profile||!npmCli||flag&&flag!=='--pack-only')throw Error('Usage: node pack.mjs <root> <new-output> <profile.json> <npm-cli.js> [--pack-only]');
  const result=produce({root,out,config:json(profile),npmCli:resolve(npmCli),packOnly:flag==='--pack-only'});
  console.log(JSON.stringify({sourceCommit:result.sourceCommit,profile:result.profile,build:result.build,artifactCount:result.artifacts.length,setDigest:result.setDigest},null,2));
}
