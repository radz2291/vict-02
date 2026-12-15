import type { UiAuthoringRegistration, UiAuthoringFragment } from '@victframework/ui';
import type { UiSvelteComponentImplementation } from '@victframework/ui-svelte';
import ExtendedMessage from './ExtendedMessage.svelte';
import ExtendedPromptInput from './ExtendedPromptInput.svelte';
import Transcript from './Transcript.svelte';
import compatibility from './chat-extended-compatibility.json' with { type: 'json' };

import { extendedChatDescriptors } from './chat-extended-descriptors.js';
export { extendedChatDescriptors } from './chat-extended-descriptors.js';

export const extendedChatImplementations: readonly UiSvelteComponentImplementation[] = extendedChatDescriptors.map((descriptor,index) => ({
  extensionId: descriptor.id, revision: descriptor.revision, rendererImplementationId: descriptor.rendererImplementationId!, abi: 'vict.ui-component-abi@1', slots: descriptor.slots ?? [], styleTargets: descriptor.styleTargets,
  component: [ExtendedMessage,ExtendedPromptInput,Transcript][index]!,
}));
export const extendedChatRegistrations: readonly UiAuthoringRegistration[] = extendedChatDescriptors.map((descriptor,index) => {
  const promptSeed: UiAuthoringFragment = { root:'composer', nodes:[{kind:'component',id:'composer',definitionId:'vict.ai.prompt-input',revision:'3',props:{value:{type:'ref',path:'state.message'}},outputs:{valueChange:{setState:{key:'message'}}}}],localState:{message:{key:'message',type:'string',initial:''}} };
  const seed: UiAuthoringFragment = index===1 ? promptSeed : index===0 ? {root:'ai',nodes:[{kind:'component',id:'ai',definitionId:descriptor.id,revision:descriptor.revision,props:{text:{type:'literal',value:'A supplied assistant response.'}}}]} : {
    root:'ai',nodes:[{kind:'component',id:'ai',definitionId:descriptor.id,revision:descriptor.revision,props:{data:{type:'literal',value:'{"version":1,"messages":[{"id":"welcome","role":"assistant","text":"A supplied public transcript.","events":[{"id":"public-step","kind":"activity","activity":{"id":"read","title":"Read project source","state":"completed","result":{"text":"Supplied public receipt"}}},{"id":"answer","kind":"text","text":"A supplied public transcript."}]}]}'}},slots:{composer:{name:'composer',children:['composer']}}},...promptSeed.nodes],localState:promptSeed.localState,
  };
  return { descriptor, label: ['Chat message with actions','Prompt input with attachments','Chat transcript'][index]!, family:'ai',category:'chat',purpose: ['Present a controlled message with explicit host action requests.','Compose text and supplied attachment metadata with typed host requests.','Present complete supplied chat messages and public execution events using the existing Conversation.'][index]!, eligibility:{kind:'standalone'}, dependencies:index===2?[{id:'vict.ai.prompt-input',revision:'3'}]:[], rules: index===0 ? [{kind:'controlledPair',prop:'feedback',output:'feedbackChange'}] : index===1 ? [{kind:'controlledPair',prop:'value',output:'valueChange'}] : [], seed,examples:[seed], guidance:[
    'Use existing VICT theme/ControlScope and @victframework/ui-ai-svelte/styles.css. Every action flag defaults false; enable only with a corresponding authorized output binding.',
    ...(descriptor.inspectionLimits ?? []),
    'Invalid structured data fails closed with a visible diagnostic. Unknown/private-reasoning fields, duplicate or empty IDs, invalid types/roles and unsupported versions are rejected. Rendering, hardware and actual host/provider constraints remain real; no execution authority is added by retaining more supplied data. Data never grants provider or execution access.',
  ] };
});
export const extendedChatCompatibility = compatibility;
