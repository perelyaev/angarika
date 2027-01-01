import { mountRscNavigation } from '@angarika/render/rsc-client';
mountRscNavigation({
  container: '#app',
  clientModules: { counter: '/client/counter.js' },
  onError: (error) => { console.error('RSC_E2E', error); },
});
