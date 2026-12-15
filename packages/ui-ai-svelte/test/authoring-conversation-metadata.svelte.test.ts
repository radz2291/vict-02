import { expect, it } from 'vitest';
import { authoringDigest, authoringImplementationCapabilities } from '@victframework/ui';
import { aiAuthoringDescriptors, aiAuthoringImplementations } from '../src/authoring/index.js';
import { aiConversationAuthoringDescriptors } from '../src/authoring/conversation-metadata.js';
import chatPins from '../src/authoring/chat-extended-compatibility.json';
import passivePins from '../src/authoring/compatibility-public-patterns.json';

it('provides the exact stock conversation descriptors and their pinned renderer implementations', () => {
  const identity = ({id, revision}: {id: string; revision: string}) => id + '@' + revision;
  expect(aiConversationAuthoringDescriptors.map(identity)).toEqual([
    'vict.ai.prompt-input@3', 'vict.ai.transcript@1', 'vict.ai.reasoning@1', 'vict.ai.tool@1',
  ]);
  for (const descriptor of aiConversationAuthoringDescriptors) {
    expect(aiAuthoringDescriptors.find(candidate => identity(candidate) === identity(descriptor))).toBe(descriptor);
    const implementation = aiAuthoringImplementations.find(candidate =>
      candidate.extensionId === descriptor.id && candidate.revision === descriptor.revision);
    expect(implementation).toBeDefined();
    const pin = [...chatPins, ...passivePins].find(candidate => identity(candidate) === identity(descriptor));
    expect(pin).toMatchObject({
      descriptorDigest: authoringDigest(descriptor),
      capabilitiesDigest: authoringDigest(authoringImplementationCapabilities(implementation!)),
    });
  }
});
