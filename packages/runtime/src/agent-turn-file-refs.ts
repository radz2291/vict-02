import {types} from 'node:util';

/** Opaque current file identity. Never carries bytes, a path, URL or a secret. */
export type AgentTurnFileRef = Readonly<{fileId: string; revision: string}>;

const UUID_V4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const uuid=(value:unknown):value is string=>typeof value==='string'&&UUID_V4.test(value);

/** The transport supplies its existing byte limit. This helper adds no arbitrary
 * catalog size limit; it validates and freezes the complete chosen order. */
export function snapshotAgentTurnFileRefs(value:unknown):readonly AgentTurnFileRef[]|undefined{
  if (!value||typeof value!=='object'||types.isProxy(value)||!Array.isArray(value)||
      Object.getPrototypeOf(value)!==Array.prototype||value.length===0||
      Reflect.ownKeys(value).length!==value.length+1) return;
  const found=new Set<string>();
  const refs:AgentTurnFileRef[]=[];
  for(let i=0;i<value.length;i++){
    const descriptor=Object.getOwnPropertyDescriptor(value,String(i));
    const row=descriptor&&'value' in descriptor?descriptor.value:undefined;
    if(!row||typeof row!=='object'||types.isProxy(row)||Reflect.ownKeys(row).length!==2) return;
    const proto=Object.getPrototypeOf(row);
    if(proto!==Object.prototype&&proto!==null)return;
    const d=Object.getOwnPropertyDescriptors(row);
    const fileId=d.fileId&&'value' in d.fileId?d.fileId.value:undefined;
    const revision=d.revision&&'value' in d.revision?d.revision.value:undefined;
    if(!uuid(fileId)||!uuid(revision)||found.has(fileId)) return;
    found.add(fileId);
    refs.push(Object.freeze({fileId,revision}));
  }
  return Object.freeze(refs);
}

export function sameAgentTurnFileRefs(a:readonly AgentTurnFileRef[]|undefined,b:readonly AgentTurnFileRef[]|undefined):boolean{
  if(a===undefined||b===undefined)return a===b;
  return a.length===b.length&&a.every((ref,i)=>ref.fileId===b[i]?.fileId&&ref.revision===b[i]?.revision);
}
