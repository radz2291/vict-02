import { extendedChatDescriptors } from './chat-extended-descriptors.js';
import { publicPatternDescriptors } from './passive-descriptors.js';

/**
 * Stock conversation presentation metadata for a plain Node authoring host.
 * Deliberately not a full AI catalog, renderer, or source of execution authority.
 * Pair with the same version's browser implementations from ./authoring.
 */
export const aiConversationAuthoringDescriptors = Object.freeze([
  ...extendedChatDescriptors.filter(item => item.id === 'vict.ai.transcript' || item.id === 'vict.ai.prompt-input'),
  ...publicPatternDescriptors.filter(item => item.id === 'vict.ai.reasoning' || item.id === 'vict.ai.tool'),
]);
