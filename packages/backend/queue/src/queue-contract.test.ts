import { describeQueuePortContract } from '@angarika/testing';
import { createMemoryQueue } from './index.js';

describeQueuePortContract(() => createMemoryQueue());
