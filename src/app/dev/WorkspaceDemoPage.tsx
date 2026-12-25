import {
  CalendarDays,
  Footprints,
  Lock,
  MapPinned,
  MessageCircle,
  MoreHorizontal,
  Newspaper,
  Search,
  Send,
  Share2,
  TrainFront,
} from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  Callout,
  Card,
  CardBody,
  dayColor,
  IconButton,
  Input,
  Menu,
  MenuItem,
  SegmentedControl,
  Textarea,
  ToggleChip,
} from '../../components/ui/index.ts';
import { TripWorkspaceLayout, type WorkspacePanel } from '../trip/TripWorkspaceLayout.tsx';
import { useTripWorkspace } from '../trip/workspaceContext.ts';

/* Invented sample content, to judge the layout with realistic density. Development builds only. */
const days = [
  {
    day: 1,
    date: 'Mon 12 Apr',
    title: 'Baixa and Alfama',
    stops: [
      { time: '09:30', name: 'Praça do Comércio', note: 'Start on the river', price: 'Free', walk: '7 min' },
      { time: '10:30', name: 'Lisbon Cathedral', note: 'Open 09:00 to 19:00', price: '€5', walk: '9 min' },
      { time: '12:30', name: 'Lunch in Alfama', note: 'Reserve ahead', price: '€22', walk: '6 min' },
      { time: '15:00', name: 'São Jorge Castle', note: 'Steep climb; take the bus up', price: '€15' },
    ],
  },
  {
    day: 2,
    date: 'Tue 13 Apr',
    title: 'Belém',
    stops: [
      {
        time: '09:00',
        name: 'Jerónimos Monastery',
        note: 'Queue builds by 10:00',
        price: '€18',
        walk: '4 min',
      },
      { time: '11:15', name: 'Pastéis de Belém', note: 'Counter is faster', price: '€6', walk: '14 min' },
      { time: '12:30', name: 'MAAT riverside walk', note: 'Flat and breezy', price: 'Free' },
    ],
  },
];

function Itinerary() {
  const workspace = useTripWorkspace();
  const [selected, setSelected] = useState<'all' | '1' | '2'>('all');
  return (
    <div className="flex flex-col gap-6 p-4 sm:p-5">
      <SegmentedControl
        label="Day"
        fullWidth
        value={selected}
        onValueChange={setSelected}
        options={[
          { value: 'all', label: 'All days' },
          { value: '1', label: 'Day 1' },
          { value: '2', label: 'Day 2' },
        ]}
      />
      {days
        .filter((d) => selected === 'all' || String(d.day) === selected)
        .map((d) => {
          const color = dayColor(d.day);
          return (
            <section key={d.day} aria-labelledby={`day-${d.day}`} className="flex flex-col gap-1">
              <div className="flex items-center gap-3">
                <span
                  style={{ background: color.bg, color: color.fg }}
                  className="tabular flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-bold"
                >
                  {d.day}
                </span>
                <div className="min-w-0 flex-1">
                  <h2 id={`day-${d.day}`} className="truncate">
                    {d.title}
                  </h2>
                  <p className="eyebrow">{d.date}</p>
                </div>
                <span className="tabular text-sm text-muted-foreground">€{d.day === 1 ? 42 : 24}</span>
              </div>
              <ol className="flex flex-col">
                {d.stops.map((stop, index) => (
                  <li key={stop.name} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3">
                    <div aria-hidden="true" className="flex flex-col items-center">
                      <span style={{ background: color.bg }} className="h-4 w-0.5 opacity-40" />
                      <span
                        style={{ borderColor: color.bg }}
                        className="size-3 shrink-0 rounded-full border-[3px] bg-surface"
                      />
                      <span style={{ background: color.bg }} className="w-0.5 flex-1 opacity-40" />
                    </div>
                    <div className="flex flex-col gap-1 py-1.5">
                      <Card interactive>
                        <div className="flex items-start gap-3 p-3">
                          <span className="tabular pt-0.5 text-sm font-bold">{stop.time}</span>
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <button
                              type="button"
                              onClick={() => workspace?.showMap()}
                              className="truncate rounded-sm text-left font-semibold hover:underline"
                            >
                              {stop.name}
                            </button>
                            <p className="text-caption text-muted-foreground">{stop.note}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Badge tone="success">Verified</Badge>
                              {index === 2 ? <Badge icon={<Lock aria-hidden="true" />}>Locked</Badge> : null}
                              <span className="tabular text-xs text-muted-foreground">{stop.price}</span>
                            </div>
                          </div>
                          <Menu
                            label={`Actions for ${stop.name}`}
                            align="end"
                            trigger={
                              <IconButton label="Stop actions" size="sm" className="-mt-1 -mr-1">
                                <MoreHorizontal aria-hidden="true" />
                              </IconButton>
                            }
                          >
                            <MenuItem onSelect={() => workspace?.openPanel('chat')}>
                              Ask about this stop
                            </MenuItem>
                            <MenuItem onSelect={() => workspace?.showMap()}>Show on map</MenuItem>
                            <MenuItem danger>Remove</MenuItem>
                          </Menu>
                        </div>
                      </Card>
                      {stop.walk ? (
                        <p className="flex items-center gap-2 pl-3 text-muted-foreground">
                          {index === 1 ? (
                            <TrainFront aria-hidden="true" className="size-3.5" />
                          ) : (
                            <Footprints aria-hidden="true" className="size-3.5" />
                          )}
                          <span className="tabular text-xs">{stop.walk}</span>
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
    </div>
  );
}

const pins = [
  { day: 1, n: 1, x: 62, y: 68 },
  { day: 1, n: 2, x: 70, y: 58 },
  { day: 1, n: 3, x: 77, y: 52 },
  { day: 1, n: 4, x: 72, y: 40 },
  { day: 2, n: 1, x: 18, y: 66 },
  { day: 2, n: 2, x: 26, y: 62 },
  { day: 2, n: 3, x: 34, y: 74 },
];

/** A stand-in for the map feature: something that visibly fills the box. */
function FakeMap() {
  return (
    <div className="relative size-full overflow-hidden bg-[color-mix(in_srgb,var(--info-subtle)_40%,var(--muted))]">
      <svg
        aria-hidden="true"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full"
      >
        <path d="M0 82 C25 74 55 90 100 70 L100 100 L0 100Z" className="fill-info-subtle" />
        {[1, 2].map((day) => (
          <polyline
            key={day}
            points={pins
              .filter((p) => p.day === day)
              .map((p) => `${p.x},${p.y}`)
              .join(' ')}
            fill="none"
            stroke={dayColor(day).hex}
            strokeWidth="3"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      {pins.map((pin) => (
        <span
          key={`${pin.day}-${pin.n}`}
          style={{ left: `${pin.x}%`, top: `${pin.y}%`, background: dayColor(pin.day).hex }}
          className="tabular absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow-md"
        >
          {pin.n}
        </span>
      ))}
    </div>
  );
}

function Chat() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-sm">
        <p className="max-w-[85%] self-end rounded-xl rounded-br-sm bg-primary px-3 py-2 text-primary-foreground">
          Make day one lighter in the afternoon.
        </p>
        <Card>
          <CardBody className="flex flex-col gap-2 p-3">
            <p>I would move the castle to Wednesday morning, when it is quieter.</p>
            <div className="flex gap-2">
              <Button size="sm">Apply</Button>
              <Button size="sm" variant="ghost">
                Dismiss
              </Button>
            </div>
          </CardBody>
        </Card>
        <div className="flex flex-wrap gap-2">
          {['Less walking', 'Rainy version'].map((hint) => (
            <ToggleChip key={hint} selected={false} onSelectedChange={() => undefined}>
              {hint}
            </ToggleChip>
          ))}
        </div>
      </div>
      <form className="flex items-end gap-2 border-t border-border p-3" onSubmit={(e) => e.preventDefault()}>
        <Textarea aria-label="Message" rows={1} autoGrow maxRows={4} placeholder="Ask for a change" />
        <IconButton label="Send" variant="primary" type="submit">
          <Send aria-hidden="true" />
        </IconButton>
      </form>
    </div>
  );
}

const panels: WorkspacePanel[] = [
  { id: 'chat', label: 'Chat', icon: <MessageCircle />, badge: 2, content: <Chat /> },
  {
    id: 'brief',
    label: 'Briefing',
    icon: <Newspaper />,
    badge: true,
    content: (
      <div className="flex flex-col gap-3 p-4">
        <Callout tone="warning" title="Metro works">
          The Blue line closes early on 13 April.
        </Callout>
        <Callout tone="info" title="Public holiday">
          None during your dates.
        </Callout>
      </div>
    ),
  },
  {
    id: 'places',
    label: 'Places',
    icon: <Search />,
    content: (
      <div className="flex flex-col gap-3 p-4">
        <Input
          aria-label="Search places"
          placeholder="Search places"
          leading={<Search aria-hidden="true" />}
        />
        {['Gulbenkian Museum', 'LX Factory', 'Miradouro da Graça'].map((name) => (
          <Card key={name}>
            <div className="flex items-center justify-between gap-2 p-3">
              <span className="truncate font-semibold">{name}</span>
              <Button size="sm" variant="outline">
                Add
              </Button>
            </div>
          </Card>
        ))}
      </div>
    ),
  },
];

export function WorkspaceDemoPage() {
  return (
    <TripWorkspaceLayout
      header={
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <h1 tabIndex={-1} className="truncate text-heading">
              Lisbon, slow and steep
            </h1>
            <p className="flex items-center gap-1.5 truncate text-caption text-muted-foreground">
              <CalendarDays aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="tabular truncate">12 to 15 Apr · 2 travelers · €1,200</span>
            </p>
          </div>
          <IconButton label="Open map" className="max-md:hidden" tooltipSide="bottom">
            <MapPinned aria-hidden="true" />
          </IconButton>
          <Button variant="outline" size="sm" leadingIcon={<Share2 aria-hidden="true" />}>
            Share
          </Button>
        </div>
      }
      itinerary={<Itinerary />}
      map={<FakeMap />}
      panels={panels}
    />
  );
}
