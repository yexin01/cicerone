import { CalendarDays, MapPinned, MessageCircle, Newspaper, Search } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { TripWorkspaceLayout, type WorkspacePanel } from '../trip/TripWorkspaceLayout.tsx';

const panels: WorkspacePanel[] = [
  {
    id: 'chat',
    label: 'Chat',
    icon: <MessageCircle />,
    content: (
      <EmptyState
        compact
        headingLevel={3}
        icon={<MessageCircle />}
        title="Ask for changes"
        description="A chat that edits the plan appears here."
      />
    ),
  },
  {
    id: 'brief',
    label: 'Briefing',
    icon: <Newspaper />,
    content: (
      <EmptyState
        compact
        headingLevel={3}
        icon={<Newspaper />}
        title="No briefing yet"
        description="Closures, holidays and practical notes for your dates appear here."
      />
    ),
  },
  {
    id: 'places',
    label: 'Places',
    icon: <Search />,
    content: (
      <EmptyState
        compact
        headingLevel={3}
        icon={<Search />}
        title="Find places"
        description="Search and saved places appear here."
      />
    ),
  },
];

export function TripPage() {
  return (
    <TripWorkspaceLayout
      header={
        <div className="flex min-w-0 flex-col">
          <h1 tabIndex={-1} className="truncate text-heading">
            Your trip
          </h1>
          <p className="truncate text-caption text-muted-foreground">Dates and travellers appear here</p>
        </div>
      }
      itinerary={
        <div className="p-4">
          <EmptyState
            headingLevel={2}
            icon={<CalendarDays />}
            title="No days planned"
            description="The day-by-day plan appears here."
          />
        </div>
      }
      map={
        <div className="flex size-full items-center justify-center p-6">
          <EmptyState
            compact
            icon={<MapPinned />}
            title="Map"
            description="Your stops and routes appear here."
          />
        </div>
      }
      panels={panels}
    />
  );
}
