/** The tools of one chat turn. */
import { canSearchWeb } from '../prompt.ts';
import { suggestFollowupsTool } from './followups.ts';
import { guideTool } from './guide.ts';
import { rememberTool } from './memory.ts';
import { checkOpeningTool } from './opening.ts';
import { lookupPlacesTool } from './places.ts';
import { proposeChangesTool } from './proposal.ts';
import { webResearchTool } from './research.ts';
import { travelTimeTool } from './travel.ts';
import type { ChatTool, Turn } from './turn.ts';
import { weatherTool } from './weather.ts';

export function createChatTools(turn: Turn): ChatTool[] {
  const { itinerary } = turn.req;
  return [
    lookupPlacesTool(turn),
    checkOpeningTool(turn),
    travelTimeTool(turn),
    weatherTool(turn),
    guideTool(turn),
    // a search that can only fail would cost a request to the model each time
    ...(canSearchWeb(turn.deps) ? [webResearchTool(turn)] : []),
    // editing needs a trip to edit
    ...(itinerary ? [proposeChangesTool(turn, itinerary)] : []),
    rememberTool(turn),
    suggestFollowupsTool(turn),
  ];
}
