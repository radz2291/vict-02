import { required, type MutableFixture } from './fixture-assertions.js';
import {it,expect} from 'vitest';
import {mount,unmount,flushSync} from 'svelte';
import {compileUiDocument,defaultSemanticElementCatalog,type UiDocument,type UiValue,type UiExtensionDescriptor} from '@victframework/ui';
import DocumentHost from '../../ui-svelte/src/document/DocumentHost.svelte';
import {catalogDescriptors,catalogImplementations} from '../../ui-svelte/src/catalog/components/catalog.js';
import {flowAuthoringDescriptors} from '../src/authoring/descriptors.js';
import {flowAuthoringImplementations} from '../src/authoring/implementations.js';
import {nestedCompositionDocument} from './composition-nested-fixture.js';
import {typedCompositionDocument} from './composition-fixtures.js';
import {migrateGraphV2ToV3,parseGraphV3,resolveGraphEdgeAppearance} from '../src/editor/model-v3.js';
import type {GraphWorkspaceContext} from '../src/composition/context.js';
import Probe from './EdgeSettingsContextProbe.svelte';
import Paths from './EdgeAppearancePaths.svelte';
const settle=async()=>{flushSync();await new Promise(r=>setTimeout(r,40));flushSync();};
const literal=(value:string|number|boolean)=>({type:'literal' as const,value});
export function appearanceSettingsDocument(): MutableFixture<UiDocument> {
 const source=typedCompositionDocument('research');for(const node of Object.values(source.nodes))if(node.kind==='component'&&['vict.flow.workspace','vict.flow.viewport','vict.flow.port'].includes(node.definitionId))node.revision='3';
 const migrated=migrateGraphV2ToV3(JSON.parse(String(required(source.localState.graph).initial)));if(!migrated.ok)throw Error('migrate');const graph=migrated.graph;graph.nodes.push({...required(graph.nodes[1]),id:'gate-b',position:{x:400,y:300}});graph.edges.push({...required(graph.edges[0]),id:'second-edge',target:'gate-b'});required(source.localState.graph).initial=JSON.stringify(graph);
 const layout=required(source.nodes.application);if(layout.kind!=='element')throw Error('layout');/* Inspector contract needs no viewport; happy-dom has no measured edge geometry. */layout.children=layout.children.filter(id=>id!=='viewport');layout.children.push('canvas-settings','edge-settings','context-probe');
 source.nodes['context-probe']={kind:'component',id:'context-probe',definitionId:'test.edge-context',revision:'1'};
 for(const [id,target] of [['canvas-settings','canvas'],['edge-settings','selection']] as const){
  source.nodes[id]={kind:'component',id,definitionId:'vict.flow.edge-settings',revision:'1',props:{target:literal(target)},slots:{content:{name:'content',children:[`${id}-color`,`${id}-width`,`${id}-route`,`${id}-reset`],scope:{schema:'vict.ui-slot-scope@1',props:[{name:'readOnly',type:'boolean'}],state:{color:{key:'color',type:'string',initial:'token:border',controlled:true},width:{key:'width',type:'number',initial:1.5,controlled:true},route:{key:'route',type:'string',initial:'bezier',controlled:true}},outputs:[{name:'reset',payload:'void'}]}}}};
  for(const key of ['color','width','route'])source.nodes[`${id}-${key}`]={kind:'element',id:`${id}-${key}`,tag:'input',children:[],classes:['nodrag','nopan','nowheel'],attributes:{'aria-label':`${target} ${key}`,type:key==='width'?'number':'text',value:{type:'ref',path:`state.${key}`},disabled:{type:'ref',path:'prop.readOnly'}},interactions:[{on:'change',action:'setState',key,value:literal(key==='width'?0:'')}]};
  source.nodes[`${id}-reset`]={kind:'component',id:`${id}-reset`,definitionId:'vict.catalog.button',revision:'1',props:{label:literal(`Reset ${target}`),disabled:{type:'ref',path:'prop.readOnly'}},outputs:{press:{emit:{output:'reset'}}}};
 }
 return source;
}
async function open(source=appearanceSettingsDocument()){const target=document.createElement('div');document.body.append(target);const writes:[string,UiValue][]=[],diagnostics:unknown[]=[];
 const probe:UiExtensionDescriptor={id:'test.edge-context',revision:'1',abi:'vict.ui-component-abi@1',events:['vict.ui-component-abi@1'],props:[],slots:[],outputs:[],rendererImplementationId:'test.edge-context',styleTargets:[]};
 const descriptors=[...catalogDescriptors,...flowAuthoringDescriptors,probe];const compiled=compileUiDocument(source,defaultSemanticElementCatalog(),descriptors);expect(compiled.ok,JSON.stringify(compiled)).toBe(true);if(!compiled.ok)throw Error('compile');
 const app=mount(DocumentHost,{target,props:{plan:compiled.plan,localState:source.localState,extensionDescriptors:descriptors,extensionImplementations:[...catalogImplementations,...flowAuthoringImplementations,{extensionId:probe.id,revision:'1',abi:'vict.ui-component-abi@1',rendererImplementationId:'test.edge-context',styleTargets:[],slots:[],requiresParentContext:true,component:Probe}],dispatch:async()=>undefined,navigate:()=>{},onStateChange:(key: string,value: UiValue)=>writes.push([key,value]),onRenderDiagnostic:(issue: unknown)=>diagnostics.push(issue)}});await settle();expect(target.querySelector('[data-edge-test-context]')?.outerHTML,JSON.stringify(diagnostics)).toContain('true');const context=(globalThis as unknown as {edgeTestContext:GraphWorkspaceContext}).edgeTestContext;
 return {target,writes,context,diagnostics,graph(){const text=[...writes].reverse().find(([key])=>key==='graph')?.[1];if(typeof text!=='string')throw Error('no graph write');const parsed=parseGraphV3(text);if(!parsed.ok)throw Error(JSON.stringify(parsed));return parsed.graph;},async close(){await unmount(app);target.remove();delete (globalThis as unknown as {edgeTestContext?:GraphWorkspaceContext}).edgeTestContext;}};
}
function input(target:Element,label:string){const node=target.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);expect(node,label).toBeTruthy();return node!;}
async function change(target:Element,label:string,value:string){const node=input(target,label);node.value=value;node.dispatchEvent(new Event('input',{bubbles:true}));await settle();}
it('ordinary native canvas controls write defaults; selected edge overrides inherit/reset with history',async()=>{const v=await open();try{expect(input(v.target,'selection color').disabled).toBe(true);const focused=input(v.target,'canvas color');focused.focus();await change(v.target,'canvas color','#8822aa');expect(input(v.target,'canvas color')).toBe(focused);expect(document.activeElement).toBe(focused);await change(v.target,'canvas width','3');expect(v.graph().edgeDefaults).toEqual({color:'#8822aa',width:3});expect(required(v.graph().nodes[0]).values.text).toBe('https://example.com/report');
 v.context.select({nodes:[],edges:['source-gate']});await settle();expect(input(v.target,'selection color').disabled).toBe(false);await change(v.target,'selection color','#22aaaa');expect(required(v.graph().edges[0]).appearance).toEqual({color:'#22aaaa'});expect(resolveGraphEdgeAppearance(v.graph(),required(v.graph().edges[0])).width).toBe(3);
 const reset=[...v.target.querySelectorAll('button')].find(x=>x.textContent==='Reset selection')!;reset.click();await settle();expect(required(v.graph().edges[0]).appearance).toBeUndefined();v.context.undo();await settle();expect(required(v.graph().edges[0]).appearance).toEqual({color:'#22aaaa'});v.context.redo();await settle();expect(required(v.graph().edges[0]).appearance).toBeUndefined();expect(v.diagnostics).toEqual([]);
 }finally{await v.close();}});
it('exact selected-edge frame refuses stale old controls and ambiguous/no selection writes',async()=>{const v=await open();try{v.context.select({nodes:[],edges:['source-gate']});await settle();const old=input(v.target,'selection color');v.context.select({nodes:[],edges:['second-edge']});await settle();const count=v.writes.length;old.value='#ff0000';old.dispatchEvent(new Event('input',{bubbles:true}));await settle();expect(v.writes).toHaveLength(count);await change(v.target,'selection color','#00aaaa');expect(required(v.graph().edges[0]).appearance).toBeUndefined();expect(required(v.graph().edges[1]).appearance).toEqual({color:'#00aaaa'});v.context.select({nodes:[],edges:['source-gate','second-edge']});await settle();expect(input(v.target,'selection color').disabled).toBe(true);const before=JSON.stringify(v.context.graph);await change(v.target,'selection color','#000000');expect(JSON.stringify(v.context.graph)).toBe(before);
 }finally{await v.close();}});
it('safe generated edge paths and markers isolate repeated same edge IDs',async()=>{for(const route of ['bezier','straight','orthogonal'] as const){const target=document.createElement('div');document.body.append(target);const app=mount(Paths,{target,props:{appearance:{route,pattern:'dash',color:'#118899',width:2,startArrow:'arrow',endArrow:'closed'}}});try{await settle();const paths=[...target.querySelectorAll<SVGPathElement>('.svelte-flow__edge-path')];expect(paths).toHaveLength(3);expect(required(paths[0]).getAttribute('d')).toMatch(route==='bezier'?/C/:route==='orthogonal'?/L/:/L/);const ids=[...target.querySelectorAll('marker')].map(m=>m.id);expect(ids).toHaveLength(6);expect(new Set(ids).size).toBe(6);for(const path of paths){expect(path.style.stroke).toBe('#118899');const url=path.getAttribute('marker-end')!;expect(ids).toContain(url.slice(5,-1));}expect(required(paths[0]).getAttribute('d')).not.toMatch(/NaN|Infinity/);}finally{await unmount(app);target.remove();}}});
it('repeated controlled nested same-edge IDs keep canvas appearance source-owned to their node',async()=>{
 const source=nestedCompositionDocument(),settings=appearanceSettingsDocument();
 const baseInner=migrateGraphV2ToV3(JSON.parse(String(required(typedCompositionDocument('research').localState.graph).initial)));if(!baseInner.ok)throw Error('inner');
 const outerOld=JSON.parse(String(required(source.localState.graph).initial));outerOld.nodeTypes[0].parameters.innerGraph.default=JSON.stringify(baseInner.graph);outerOld.nodes.push({...outerOld.nodes[0],id:'outer-two',position:{x:900,y:60}});const migrated=migrateGraphV2ToV3(outerOld);if(!migrated.ok)throw Error('outer');required(source.localState.graph).initial=JSON.stringify(migrated.graph);
 for(const node of Object.values(source.nodes))if(node.kind==='component'&&['vict.flow.workspace','vict.flow.viewport','vict.flow.port'].includes(node.definitionId))node.revision='3';
 for(const id of ['canvas-settings','edge-settings','context-probe','canvas-settings-color','canvas-settings-width','canvas-settings-route','canvas-settings-reset','edge-settings-color','edge-settings-width','edge-settings-route','edge-settings-reset'])source.nodes[id]=required(settings.nodes[id]);
 const application=required(source.nodes.application);if(application.kind!=='element')throw Error('app');application.children=application.children.filter(id=>id!=='viewport');application.children.push('canvas-settings','edge-settings','context-probe');
 const v=await open(source);try{const a=v.target.querySelector('.svelte-flow__node[data-id="outer-node"]')!,b=v.target.querySelector('.svelte-flow__node[data-id="outer-two"]')!;expect(a).toBeTruthy();expect(b).toBeTruthy();await change(a,'canvas color','#1188aa');const outer=v.graph();const edited=outer.nodes.find(n=>n.id==='outer-node')!,sibling=outer.nodes.find(n=>n.id==='outer-two')!;const inner=parseGraphV3(String(edited.values.innerGraph));expect(inner.ok&&inner.graph.edgeDefaults).toEqual({color:'#1188aa'});expect(sibling.values.innerGraph).toBeUndefined();expect(required(required(outer.nodeTypes[0]).parameters.innerGraph).default).toBe(JSON.stringify(baseInner.graph));expect(input(b,'canvas color').value).toBe('token:border');expect(outer.revision).toBe(1);expect(inner.ok&&inner.graph.revision).toBe(1);
 }finally{await v.close();}
});

it('native select input/change duplicate is one canonical edit and one Undo',async()=>{
 const source=appearanceSettingsDocument(),route=required(source.nodes['canvas-settings-route']);if(route.kind!=='element')throw Error('Fixture');route.tag='select';delete route.attributes!.type;route.children=['route-bezier','route-straight'];
 for(const value of ['bezier','straight']){source.nodes[`route-${value}`]={kind:'element',id:`route-${value}`,tag:'option',children:[`route-${value}-text`],attributes:{value:literal(value)}};source.nodes[`route-${value}-text`]={kind:'text',id:`route-${value}-text`,content:{type:'literal',value}};}
 const v=await open(source);try{
  const before=v.context.graph.revision,select=v.target.querySelector<HTMLSelectElement>('select[aria-label="canvas route"]')!;select.value='straight';select.dispatchEvent(new Event('input',{bubbles:true}));await settle();select.dispatchEvent(new Event('change',{bubbles:true}));await settle();
  expect.soft(v.context.graph.revision).toBe(before+1);expect(v.context.graph.edgeDefaults).toEqual({route:'straight'});v.context.undo();await settle();expect(v.context.graph.edgeDefaults).toBeUndefined();expect(select.value).toBe('bezier');
 }finally{await v.close();}
});

it('effective inherited values may be explicitly pinned, repeated writes preserve partial overrides and reset',async()=>{
 const v=await open();try{
  v.context.select({nodes:[],edges:['source-gate']});await settle();await change(v.target,'selection color','#123456');await change(v.target,'selection route','bezier');
  expect(required(v.context.graph.edges[0]).appearance).toEqual({color:'#123456',route:'bezier'});const revision=v.context.graph.revision;await change(v.target,'selection route','bezier');expect.soft(v.context.graph.revision).toBe(revision);
  await change(v.target,'canvas route','straight');expect(resolveGraphEdgeAppearance(v.context.graph,required(v.context.graph.edges[0])).route).toBe('bezier');expect(required(v.context.graph.edges[0]).appearance).toEqual({color:'#123456',route:'bezier'});
  [...v.target.querySelectorAll('button')].find(button=>button.textContent==='Reset selection')!.click();await settle();expect(required(v.context.graph.edges[0]).appearance).toBeUndefined();expect(resolveGraphEdgeAppearance(v.context.graph,required(v.context.graph.edges[0])).route).toBe('straight');
 }finally{await v.close();}
});
