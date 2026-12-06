import { catalogButtonDescriptor } from '../../../../ui-svelte/src/catalog/components/descriptors.ts';

export const nativeOptions = {
  uiExtensions: [catalogButtonDescriptor],
  capabilities: [{ id: 'chat.save-message', revision: '1' }],
  contracts: [{ id: 'chat.send-input', revision: '1' }],
};
