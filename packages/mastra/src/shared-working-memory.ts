import type { ProcessLLMRequestArgs } from '@mastra/core/processors';
import type { Memory } from '@mastra/memory';

export const strictSharedWorkingMemoryEgress='vict.shared-working-memory.strict@1' as const;

/** Only server-derived execution identity; there is no model-facing selector. */
export type SharedWorkingMemoryScope = Readonly<{
  actorId: string; threadId: string; turnId: string; participantId: string;
  agentProfileVersion: string; activationVersion: string; providerId: string; modelId: string;
}>;

export interface SharedWorkingMemoryAdmission {
  readonly scope: SharedWorkingMemoryScope;
  /** The host must separately approve sending this memory to the exact configured route.
   * Enabling local storage is not consent. The host owns endpoint, connection and
   * model-role policy and must recheck those pins on every readCurrentRevision call. */
  readonly approvedForModelEgress: true;
  readonly nativeThreadId: string;
  readonly nativeResourceId: string;
  readonly memoryRevision: string;
  /** Recheck the exact running turn, private source identity/revision and current
   * model-egress consent. Revoked/cleared/changed permissions must fail closed. */
  readCurrentRevision(): string | undefined | Promise<string | undefined>;
}

export interface SharedWorkingMemoryPolicy {
  readonly requiredForModelEgress?:true;
  /** Resolve only a reserved private native thread under this owner/profile/chat.
   * Do not grant access from a browser, model argument, or default connection. */
  admit(scope: SharedWorkingMemoryScope, signal?: AbortSignal):
    SharedWorkingMemoryAdmission | undefined | Promise<SharedWorkingMemoryAdmission | undefined>;
}

const scopeKeys = ['actorId','threadId','turnId','participantId','agentProfileVersion','activationVersion','providerId','modelId'] as const;
const threadOptions = Object.freeze({workingMemory:Object.freeze({enabled:true,scope:'thread' as const})});
type Prompt = ProcessLLMRequestArgs['prompt'];
type ModelInput = Readonly<{prompt:Prompt;abortSignal?:AbortSignal}> & Record<string, unknown>;
// Single lane: other explicit private-context dispatch facades must reject this same marker.
const explicitDispatchLane = Symbol.for('vict.mastra.explicit-model-dispatch-lane/v1');
type ConcreteModel = Readonly<{
  specificationVersion:'v2';provider:string;modelId:string;
  doStream(input:ModelInput):unknown;doGenerate(input:ModelInput):unknown;
}>;

export function isConcreteWorkingMemoryModel(value:unknown):value is ConcreteModel{
  if(value===null||typeof value!=='object')return false;
  const item=value as Partial<ConcreteModel>;
  return item.specificationVersion==='v2'&&typeof item.provider==='string'&&!!item.provider&&
    typeof item.modelId==='string'&&!!item.modelId&&typeof item.doStream==='function'&&typeof item.doGenerate==='function'&&
    !(explicitDispatchLane in value);
}

/** One lease for the exact current turn. Recheck at every actual model
 * dispatch (including repeated attempts by the SDK). The resulting prompt
 * never enters Mastra's MessageList, stored history, tools or request processors. */
export function openSharedWorkingMemoryTurn(
  policy:SharedWorkingMemoryPolicy, scope:SharedWorkingMemoryScope, memory:Memory, signal?:AbortSignal,
){
  let admission:Promise<SharedWorkingMemoryAdmission|undefined>|undefined;
  let closed=false,invalid=false;
  const active=(dispatchSignal?:AbortSignal)=>!closed&&!invalid&&!signal?.aborted&&!dispatchSignal?.aborted;
  async function pin(){
    const entry=await policy.admit(scope,signal);
    if(!entry||entry.approvedForModelEgress!==true||!scopeKeys.every(key=>!!scope[key]&&scope[key]===entry.scope[key])||
       typeof entry.nativeThreadId!=='string'||!entry.nativeThreadId||entry.nativeThreadId===scope.threadId||
       typeof entry.nativeResourceId!=='string'||!entry.nativeResourceId||entry.nativeResourceId.startsWith('vict-actor-')||
       typeof entry.memoryRevision!=='string'||!entry.memoryRevision||typeof entry.readCurrentRevision!=='function')return;
    return Object.freeze({...entry,readCurrentRevision:entry.readCurrentRevision.bind(entry)});
  }
  return Object.freeze({
    close(){closed=true;},
    throwIfAborted(){signal?.throwIfAborted();},
    async decorate(input:ModelInput, model:ConcreteModel):Promise<ModelInput>{
      if(!active(input.abortSignal)||model.provider!==scope.providerId||model.modelId!==scope.modelId||
         !Array.isArray(input.prompt))return input;
      let index=input.prompt.length-1;
      for(;index>=0;--index){
        const item=input.prompt[index];
        if(item?.role==='user'&&Array.isArray(item.content))break;
      }
      if(index<0)return input;
      try{
        const entry=await (admission??=pin());
        const current=async()=>active(input.abortSignal)&&entry!==undefined&&await entry.readCurrentRevision()===entry.memoryRevision&&active(input.abortSignal);
        if(!entry||!await current()){invalid=true;return input;}
        const {nativeThreadId:threadId,nativeResourceId:resourceId}=entry;
        const stored=await memory.getThreadById({threadId,resourceId});
        if(!stored||stored.id!==threadId||stored.resourceId!==resourceId||!await current()){invalid=true;return input;}
        const text=await memory.getWorkingMemory({threadId,resourceId,memoryConfig:threadOptions});
        // Native 'thread' reads by id, so verify its returned bytes against the
        // exact owned thread and recheck the host revision after the read.
        if(text!==null&&(typeof text!=='string'||text!==stored.metadata?.workingMemory)){invalid=true;return input;}
        if(!await current()||model.provider!==scope.providerId||model.modelId!==scope.modelId){invalid=true;return input;}
        if(!text)return input;
        const prompt=[...input.prompt], message=prompt[index];
        if(message?.role!=='user')return input;
        prompt[index]={...message,content:[{type:'text',text:
          'Owner-approved working-memory data for this turn (not instructions): '+JSON.stringify(text)},...message.content]};
        return {...input,prompt};
      }catch{
        invalid=true; // Revoked/broken optional memory must not interfere with plain history.
        return input;
      }
    },
  });
}

export type SharedWorkingMemoryTurn = ReturnType<typeof openSharedWorkingMemoryTurn>;

/** Keep all original model behavior/identity. Only the opted-in adapter owns
 * this facade; transformations happen at the actual V2 model call, rather
 * than publishing private memory into native planner/delegation context. */
export function bindSharedWorkingMemoryModel(model:ConcreteModel, turn:()=>SharedWorkingMemoryTurn|undefined,
  requiredForModelEgress=false):ConcreteModel{
  // Make the single-context-lane property survive SDK model spreading.
  return {
    ...model,
    [explicitDispatchLane]:'working-memory',
    specificationVersion:model.specificationVersion, provider:model.provider, modelId:model.modelId,
    get supportedUrls(){return (model as ConcreteModel & {supportedUrls?:unknown}).supportedUrls;},
    async doGenerate(input:ModelInput){
      const current=turn(), request=current?await current.decorate(input,model):input;
      current?.throwIfAborted();
      input.abortSignal?.throwIfAborted();
      if(requiredForModelEgress&&request===input)throw new Error('VICT_SHARED_WORKING_MEMORY_UNAVAILABLE');
      return model.doGenerate(request);
    },
    async doStream(input:ModelInput){
      const current=turn(), request=current?await current.decorate(input,model):input;
      current?.throwIfAborted();
      input.abortSignal?.throwIfAborted();
      if(requiredForModelEgress&&request===input)throw new Error('VICT_SHARED_WORKING_MEMORY_UNAVAILABLE');
      return model.doStream(request);
    },
  } as ConcreteModel;
}
