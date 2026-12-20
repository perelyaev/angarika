import { describeMailContract } from './mail-contract.js';
import { createMemoryMail } from './memory-mail.js';

describeMailContract('MemoryMail', () => {
  const mail = createMemoryMail();
  return {
    mail,
    received: () => mail.received(),
    close: () => {
      mail.clear();
      return Promise.resolve();
    },
  };
});
