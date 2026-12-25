/** Every agent's demo behaviour in one place. Two agents claiming one purpose fails at startup. */
import { mergeMockHandlers } from '../providers/llm/mock.ts';
import { mockHandlers as brief } from './brief/mock.ts';
import { mockHandlers as chat } from './chat/mock.ts';
import { mockHandlers as importing } from './import/mock.ts';
import { mockHandlers as personalization } from './personalization/mock.ts';
import { mockHandlers as planner } from './planner/mock.ts';

export const allMockHandlers = mergeMockHandlers(planner, chat, importing, brief, personalization);
