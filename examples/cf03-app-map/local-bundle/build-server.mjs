import { basename, dirname, resolve, join } from 'node:path';
import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const repo = resolve(process.argv[2]), app = resolve(process.argv[3]);
const source = resolve(repo, 'examples/cf03-app-map');
const { build } = await import(pathToFileURL(resolve(repo, 'node_modules/vite/dist/node/index.js')).href);
const { svelte } = await import(pathToFileURL(resolve(repo, 'node_modules/@sveltejs/vite-plugin-svelte/src/index.js')).href);
const { transform } = await import(pathToFileURL(resolve(repo, 'node_modules/esbuild/lib/main.js')).href);
const plugin = await readFile(join(source,'vite.config.ts'),'utf8');
const start = plugin.indexOf('function map(): Plugin');
const end = plugin.indexOf('export default defineConfig',start);
if(start < 0 || end < start) throw new Error('Cannot locate exact loopback map plugin.');
const id='\x00cf03-deploy-entry.ts';
const fixture=join(source,'fixture.ts');
const starter=`
import * as exactFixture from ${JSON.stringify(fixture)};
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
type openFixture = typeof exactFixture.openFixture;
const installDir = dirname(fileURLToPath(import.meta.url));
const root = join(installDir, 'app-map');
${plugin.slice(start,end)}
const port = Number(process.env.CF03_MAP_PORT ?? 5274);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid loopback port.');
let middleware;
const types = new Map([['.js','text/javascript'],['.css','text/css'],['.html','text/html'],['.svg','image/svg+xml'],['.woff2','font/woff2']]);
const server = createServer((req,res)=>{
  middleware(req,res,()=>{
    void (async()=>{
      if(req.method!=='GET'||req.url?.includes('?')||req.url?.includes('%')){res.writeHead(404).end();return;}
      const path=req.url==='/' ? '/index.html' : req.url;
      if(path!=='/index.html'&&!/^\\/assets\\/[a-zA-Z0-9_.-]+$/u.test(path??'')){res.writeHead(404).end();return;}
      try {
        const bytes=await readFile(join(installDir,'public',path));
        res.writeHead(200,{'Content-Type':types.get(extname(path))??'application/octet-stream','X-Content-Type-Options':'nosniff'}).end(bytes);
      } catch {res.writeHead(404).end();}
    })();
  });
});
map().configureServer({ config:{ server:{port, host:'127.0.0.1',strictPort:true},logger:console }, httpServer:server,
  ssrLoadModule:async id=>{if(id!=='/fixture.ts')throw Error('Unexpected server module.');return exactFixture;},
  middlewares:{ use(handler){middleware=handler;} } });
server.listen(port,'127.0.0.1');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
`;
await build({
  configFile: false, root: repo, plugins: [{
    name:'cf03-distribution-entry', resolveId(spec){if(spec.endsWith('cf03-deploy-entry'))return id;}, async load(spec){if(spec===id)return (await transform(starter,{loader:"ts",target:"node24",format:"esm"})).code;},
  },svelte()],
  ssr: { noExternal: [/^@victframework\//,'bits-ui','@shadcn-svelte/primitives','runed','svelte-toolbelt'] },
  build:{ ssr:'cf03-deploy-entry', target:'node24', sourcemap:false,
    outDir:join(app,'dist'), emptyOutDir:false, rollupOptions:{output:{entryFileNames:'server.mjs',chunkFileNames:'server-[hash].mjs'}}},
});
await mkdir(join(app,'dist','cf03-shift-desk'),{recursive:true});
for(const name of ['app.yaml','declarations'])await cp(join(repo,'examples/cf03-shift-desk',name),join(app,'dist','cf03-shift-desk',name),{recursive:true});
