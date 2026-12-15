import { ToolSearchProcessor, type Processor } from '@mastra/core/processors';
import type { Tool } from '@mastra/core/tools';

export const governedToolSearchTools = ['search_tools', 'load_tool'] as const;
export type GovernedToolSearchHelper = (typeof governedToolSearchTools)[number];
export type SearchableCapability = Readonly<{id:string;revision:string}>;
export type GovernedToolSearchScope = Readonly<{
  actorId:string;threadId:string;turnId:string;workspaceId:string;agentProfileVersion:string;activationVersion:string;
}>;
export interface GovernedToolSearchAdmission {
  readonly scope:GovernedToolSearchScope;
  /** Exact live owner control for each independent read-only helper. */
  allowsHelper(helper:GovernedToolSearchHelper):boolean|Promise<boolean>;
  allowsCapability(ref:SearchableCapability):boolean|Promise<boolean>;
  stillCurrent():boolean|Promise<boolean>;
}
export interface GovernedToolSearchPolicy {
  readonly workspaceId:string;
  /** Candidate tool references must already be admitted by VICT for this activation. */
  readonly candidates:readonly SearchableCapability[];
  admit(scope:GovernedToolSearchScope):GovernedToolSearchAdmission|undefined|Promise<GovernedToolSearchAdmission|undefined>;
}

type Bound = Readonly<{ref:SearchableCapability;name:string;tool:unknown}>;
type Executable=Tool<any,any>&{execute:(...args:unknown[])=>unknown};
const unavailable=Object.freeze({error:true,code:'VICT_TOOL_DISCOVERY_UNAVAILABLE'});
const names:ReadonlySet<string>=new Set(governedToolSearchTools);
const alias=/^[a-zA-Z0-9_-]{1,64}$/u;
const scopeFields=['actorId','threadId','turnId','workspaceId','agentProfileVersion','activationVersion'] as const;

function executable(tool:unknown):tool is Executable {
  return !!tool && typeof tool==='object' && typeof (tool as Executable).execute==='function';
}

export async function openGovernedToolSearch(policy:GovernedToolSearchPolicy, turn:Omit<GovernedToolSearchScope,'workspaceId'>,
  input:readonly Bound[], signal:AbortSignal|undefined, consumeToolCall:()=>boolean){
  const scope=Object.freeze({...turn,workspaceId:policy.workspaceId});
  if(signal?.aborted||!scopeFields.every(key=>typeof scope[key]==='string'&&scope[key].length>0)||!input.length)return;
  const admission=await policy.admit(scope);
  if(!admission||scopeFields.some(key=>admission.scope[key]!==scope[key]))return;
  let closed=false,revoked=false;
  const current=async()=>{
    if(closed||revoked||signal?.aborted)return false;
    try{if(await admission.stillCurrent()&&!closed&&!revoked&&!signal?.aborted)return true;}catch{/* Failed policy is a refusal. */}
    revoked=true;return false;
  };
  const helper=async(name:GovernedToolSearchHelper)=>{
    try{return await current()&&await admission.allowsHelper(name)&&await current();}
    catch{return false;}
  };
  if(!await helper('search_tools')||!await helper('load_tool'))return;
  const capability=async(ref:SearchableCapability)=>{
    try{return await helper('search_tools')&&await helper('load_tool')&&await admission.allowsCapability(ref)&&await current();}
    catch{return false;}
  };
  const catalog:Record<string,Tool<any,any>>=Object.create(null);
  const parked=new Set<string>();
  for(const {ref,name,tool} of input){
    if(!alias.test(name)||names.has(name)||parked.has(name)||!executable(tool)||tool.id!==ref.id)
      throw new Error('VICT_TOOL_DISCOVERY_INVALID_BINDING');
    parked.add(name);
    const execute=tool.execute.bind(tool);
    // Native discovery keys off tool.id, while VICT's provider map uses a safe alias.
    // Expose that already-pinned alias to this processor only. Forward untouched
    // arguments to the *original* executor (no second schema normalization).
    catalog[name]=new Proxy(tool,{
      get(target,property){
        if(property==='id')return name;
        if(property==='execute')return async(...args:unknown[])=>{
          if(!await capability(ref))return unavailable;
          const result=await execute(...args);
          return await capability(ref)?result:unavailable;
        };
        const value=Reflect.get(target,property,target);
        return typeof value==='function'?value.bind(target):value;
      },
    });
  }
  const refs=new Map(input.map(row=>[row.name,row.ref] as const));
  const native=new ToolSearchProcessor({tools:catalog,injectCatalog:false,search:{autoLoad:false},storage:'in-memory',
    filter:async({toolName,tool})=>catalog[toolName]===tool&&!!refs.get(toolName)&&await capability(refs.get(toolName)!)});
  const discovered=new Set<string>(),loaded=new Set<string>();
  const tag='vict-governed-tool-search';
  const processor:Processor={
    id:tag,
    async processInputStep(step){
      const plain=Object.fromEntries(Object.entries(step.tools??{}).filter(([name])=>!names.has(name)&&!parked.has(name)));
      const list=step.messageList;
      list.clearSystemMessages(tag);
      if(!await helper('search_tools')||!await helper('load_tool')){
        native.clearAllState();loaded.clear();discovered.clear();return {tools:plain};
      }
      const messageList=new Proxy(list,{get(target,property){
        if(property==='addSystem')return (content:Parameters<typeof list.addSystem>[0])=>target.addSystem(content,tag);
        return Reflect.get(target,property,target);
      }});
      const out=await native.processInputStep({...step,tools:plain,messageList});
      if(!await helper('search_tools')||!await helper('load_tool')){
        list.clearSystemMessages(tag);native.clearAllState();loaded.clear();discovered.clear();return {tools:plain};
      }
      const result:Record<string,unknown>={...plain};
      for(const name of loaded){
        if(out.tools[name as keyof typeof out.tools]===catalog[name]&&await capability(refs.get(name)!))result[name]=catalog[name];
      }
      for(const name of governedToolSearchTools){
        const entry=out.tools[name];
        if(!executable(entry))continue;
        const execute=entry.execute.bind(entry);
        result[name]=new Proxy(entry,{get(target,property){
          if(property!=='execute'){
            const value=Reflect.get(target,property,target);
            return typeof value==='function'?value.bind(target):value;
          }
          return async(...args:unknown[])=>{
            if(!await helper(name)||!consumeToolCall())return unavailable;
            if(name==='search_tools'){
              const answer=await execute(...args);
              if(!await helper(name)||!answer||typeof answer!=='object'||!('results' in answer)||!Array.isArray(answer.results))return unavailable;
              const safe=[];
              for(const row of answer.results){
                const ref=typeof row?.name==='string'?refs.get(row.name):undefined;
                if(!ref||!await capability(ref)||typeof row.score!=='number'||!Number.isFinite(row.score))continue;
                discovered.add(row.name);
                safe.push({name:row.name,description:catalog[row.name]!.description,score:row.score});
              }
              return await helper(name)?{results:safe,message:safe.length?'Load a matching tool by name.':'No eligible tool matched.'}:unavailable;
            }
            // Only names returned by this turn's authorized search can be loaded.
            const asked=args[0] as {toolName?:unknown;toolNames?:unknown}|undefined;
            const requested=typeof asked?.toolName==='string'&&asked.toolNames===undefined?[asked.toolName]:
              asked?.toolName===undefined&&Array.isArray(asked?.toolNames)?asked.toolNames:[];
            if(!requested.length)return unavailable;
            for(const key of requested){
              const ref=typeof key==='string'?refs.get(key):undefined;
              if(!ref||!discovered.has(key)||!await capability(ref))return unavailable;
            }
            const answer=await execute(...args);
            if(!await helper(name)||!answer||typeof answer!=='object'||!('success' in answer)||answer.success!==true)return unavailable;
            for(const key of requested){
              if(!await capability(refs.get(key)!))return unavailable;
            }
            for(const key of requested)loaded.add(key);
            return {success:true,loaded:requested};
          };
        }});
      }
      return {tools:result};
    },
  };
  return {processor,close(){closed=true;native.clearAllState();loaded.clear();discovered.clear();}};
}
