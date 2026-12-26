import {
  ArrowRight,
  Bus,
  Copy,
  Download,
  Footprints,
  Heart,
  Info,
  LayoutList,
  Lock,
  Map as MapIcon,
  MapPin,
  MoreHorizontal,
  Plus,
  Search,
  Settings2,
  Share2,
  Trash2,
  Utensils,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  Avatar,
  Badge,
  Button,
  Callout,
  Card,
  CardBody,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Chip,
  Collapsible,
  Combobox,
  confirm,
  DateInput,
  dayColor,
  Dialog,
  EmptyState,
  ErrorState,
  ExternalLink,
  Field,
  IconButton,
  Input,
  Kbd,
  LinkButton,
  LoadingBlock,
  MarkdownText,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  Popover,
  Progress,
  RadioGroup,
  SandboxedHtml,
  SegmentedControl,
  Select,
  Separator,
  Sheet,
  Skeleton,
  Slider,
  Spinner,
  Stepper,
  Switch,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Textarea,
  toast,
  ToggleChip,
  Tooltip,
  useDisclosure,
  type ButtonVariant,
  type Tone,
} from '../../components/ui/index.ts';
import { Page, PageHeader, Section } from '../layout/Page.tsx';

const tones: Tone[] = ['neutral', 'primary', 'accent', 'success', 'warning', 'danger', 'info'];
const variants: ButtonVariant[] = ['primary', 'secondary', 'outline', 'ghost', 'danger', 'link'];
const swatches = [
  ['background', 'bg-background'],
  ['surface', 'bg-surface'],
  ['raised', 'bg-surface-raised'],
  ['muted', 'bg-muted'],
  ['border', 'bg-border'],
  ['input', 'bg-input'],
  ['foreground', 'bg-foreground'],
  ['primary', 'bg-primary'],
  ['primary subtle', 'bg-primary-subtle'],
  ['accent', 'bg-accent'],
  ['success', 'bg-success'],
  ['warning', 'bg-warning'],
  ['danger', 'bg-danger'],
  ['info', 'bg-info'],
] as const;

const cities = ['Lisbon, Portugal', 'Ljubljana, Slovenia', 'Lyon, France', 'Lima, Peru', 'Lecce, Italy'];

const markdownSample = `## Getting around
The **28 tram** is crowded after 10:00. See [the operator](https://www.carris.pt) for passes.

- Validate every ride
- [ ] Buy a day card

| Line | Every |
| ---- | ----: |
| 15E  | 12 min |

A relative [link](/trips) and a \`javascript:\` [one](javascript:alert(1)) stay text.`;

const chipsHtml = `<style>.c{display:inline-block;border:1px solid #8884;border-radius:999px;padding:6px 14px;margin:6px 6px 6px 0;text-decoration:none}</style>
<a class="c" href="https://www.google.com/search?q=lisbon+strikes">lisbon strikes</a><a class="c" href="https://www.google.com/search?q=belem+opening+hours">belem opening hours</a>`;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="eyebrow">{label}</p>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

function Foundations() {
  return (
    <Section title="Colour and type" description="Semantic tokens; both themes come from the same names.">
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-7">
        {swatches.map(([name, className]) => (
          <figure key={name} className="flex min-w-0 flex-col gap-1">
            <div className={`h-14 rounded-lg border border-border ${className}`} />
            <figcaption className="truncate text-xs text-muted-foreground">{name}</figcaption>
          </figure>
        ))}
      </div>
      <Row label="Day palette">
        {Array.from({ length: 8 }, (_, index) => {
          const color = dayColor(index + 1);
          return (
            <span
              key={color.cssVar}
              style={{ background: color.bg, color: color.fg }}
              className="tabular flex size-10 items-center justify-center rounded-full font-bold"
            >
              {index + 1}
            </span>
          );
        })}
      </Row>
      <div className="flex flex-col gap-3">
        <p className="text-display">Display, a journey</p>
        <p className="text-title">Title, three days in Porto</p>
        <p className="text-heading">Heading, day one</p>
        <p className="text-subheading">Subheading, morning</p>
        <p className="text-base">
          Body: the old town wakes late, so start on the river and climb after lunch.
        </p>
        <p className="text-sm text-muted-foreground">Small muted: walking times are estimates.</p>
        <p className="eyebrow">Eyebrow label</p>
        <p className="tabular">09:30 → 11:45 · 2.4 km · €18.50</p>
      </div>
    </Section>
  );
}

function Actions() {
  const [loading, setLoading] = useState(false);
  return (
    <Section title="Buttons">
      <Row label="Variants">
        {variants.map((variant) => (
          <Button key={variant} variant={variant}>
            {variant}
          </Button>
        ))}
      </Row>
      <Row label="Sizes, icons and states">
        <Button size="sm" leadingIcon={<Plus aria-hidden="true" />}>
          Small
        </Button>
        <Button leadingIcon={<Plus aria-hidden="true" />}>Medium</Button>
        <Button size="lg" trailingIcon={<ArrowRight aria-hidden="true" />}>
          Large
        </Button>
        <Button
          loading={loading}
          onClick={() => {
            setLoading(true);
            window.setTimeout(() => setLoading(false), 2000);
          }}
        >
          Save trip
        </Button>
        <Button loading variant="outline">
          Saving
        </Button>
        <Button disabled>Disabled</Button>
        <LinkButton to="/plan" variant="outline">
          Link button
        </LinkButton>
      </Row>
      <Row label="Icon buttons">
        <IconButton label="Share" size="sm">
          <Share2 aria-hidden="true" />
        </IconButton>
        <IconButton label="Save to wishlist">
          <Heart aria-hidden="true" />
        </IconButton>
        <IconButton label="Copy link" variant="outline">
          <Copy aria-hidden="true" />
        </IconButton>
        <IconButton label="Add stop" variant="primary" size="lg">
          <Plus aria-hidden="true" />
        </IconButton>
        <IconButton label="Delete" variant="danger">
          <Trash2 aria-hidden="true" />
        </IconButton>
      </Row>
    </Section>
  );
}

function Inputs() {
  const [travellers, setTravellers] = useState(2);
  const [date, setDate] = useState('2027-04-12');
  const [pace, setPace] = useState('balanced');
  const [view, setView] = useState<'list' | 'map'>('list');
  const [budget, setBudget] = useState(1200);
  const [interests, setInterests] = useState(['Food']);
  const [query, setQuery] = useState('');
  const [agree, setAgree] = useState(true);
  const options = query.length < 1 ? [] : cities.filter((c) => c.toLowerCase().includes(query.toLowerCase()));
  return (
    <Section title="Inputs">
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Destination" hint="A city, or several.">
          <Combobox
            inputValue={query}
            onInputChange={setQuery}
            options={options}
            getOptionKey={(city) => city}
            getOptionLabel={(city) => city}
            onSelect={(city) => toast.info(`Chose ${city}`)}
            emptyText={query ? 'No places match' : undefined}
            renderOption={(city) => (
              <>
                <MapPin aria-hidden="true" className="size-4 text-muted-foreground" />
                {city}
              </>
            )}
            footer="Demo data"
            placeholder="Try “L”"
            leading={<Search aria-hidden="true" />}
          />
        </Field>
        <Field label="Start date" optional>
          <DateInput value={date} onValueChange={setDate} />
        </Field>
        <Field label="Trip name" error="Give the trip a name." required>
          <Input placeholder="Spring in Portugal" />
        </Field>
        <Field label="Currency">
          <Select
            options={[
              { value: 'EUR', label: 'Euro (EUR)' },
              { value: 'USD', label: 'US dollar (USD)' },
            ]}
            defaultValue="EUR"
          />
        </Field>
        <Field label="Budget" hint="For the whole party, on the ground.">
          <Input inputMode="numeric" leading="€" trailing="total" defaultValue="1,200" className="tabular" />
        </Field>
        <Field label="Disabled">
          <Input disabled defaultValue="Locked value" />
        </Field>
        <Field label="Anything else?" className="sm:col-span-2">
          <Textarea autoGrow placeholder="Anniversary trip, slow mornings…" />
        </Field>
        <Stepper label="Travelers" value={travellers} onValueChange={setTravellers} min={1} max={20} />
        <Slider
          label="Daily budget"
          value={budget}
          onValueChange={setBudget}
          min={200}
          max={3000}
          step={50}
          formatValue={(value) => `€${value.toLocaleString('en')}`}
        />
        <RadioGroup
          label="Pace"
          variant="cards"
          value={pace}
          onValueChange={setPace}
          options={[
            { value: 'relaxed', label: 'Relaxed', description: '2 to 3 stops a day' },
            { value: 'balanced', label: 'Balanced', description: '3 to 5 stops a day' },
            { value: 'packed', label: 'Packed', description: 'As much as fits' },
          ]}
        />
        <div className="flex flex-col gap-4">
          <RadioGroup
            label="Getting around"
            orientation="horizontal"
            defaultValue="walk"
            options={[
              { value: 'walk', label: 'Walk' },
              { value: 'transit', label: 'Transit' },
              { value: 'drive', label: 'Drive', disabled: true },
            ]}
          />
          <Checkbox label="Step-free routes" description="Avoid stairs where we can." />
          <Checkbox label="Keep my locked stops" checked={agree} onCheckedChange={setAgree} />
          <Checkbox label="Select all days" indeterminate />
          <Switch
            label="Learn from my edits"
            description="Suggestions only; you approve them."
            defaultChecked
          />
          <Switch label="Use miles" />
        </div>
      </div>
      <Row label="Segmented control">
        <SegmentedControl
          label="View"
          value={view}
          onValueChange={setView}
          options={[
            { value: 'list', label: 'List', icon: <LayoutList aria-hidden="true" /> },
            { value: 'map', label: 'Map', icon: <MapIcon aria-hidden="true" /> },
          ]}
        />
        <SegmentedControl
          label="Travel mode"
          iconOnly
          size="sm"
          value="walk"
          onValueChange={() => undefined}
          options={[
            { value: 'walk', label: 'Walk', icon: <Footprints aria-hidden="true" /> },
            { value: 'bus', label: 'Bus', icon: <Bus aria-hidden="true" /> },
          ]}
        />
      </Row>
      <Row label="Chips">
        {['Food', 'Museums', 'Nature', 'Nightlife', 'Architecture'].map((interest) => (
          <ToggleChip
            key={interest}
            selected={interests.includes(interest)}
            onSelectedChange={(selected) =>
              setInterests((all) => (selected ? [...all, interest] : all.filter((i) => i !== interest)))
            }
          >
            {interest}
          </ToggleChip>
        ))}
        <Chip icon={<Utensils aria-hidden="true" />}>Vegetarian</Chip>
        <Chip onRemove={() => toast.info('Removed')} removeLabel="Remove Alex">
          Alex, 8 years
        </Chip>
      </Row>
    </Section>
  );
}

function Display() {
  return (
    <Section title="Display and feedback">
      <Row label="Badges">
        {tones.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
        <Badge tone="success" variant="solid">
          Verified
        </Badge>
        <Badge tone="warning" variant="outline" icon={<Info aria-hidden="true" />}>
          Estimate
        </Badge>
        <Badge icon={<Lock aria-hidden="true" />}>Locked</Badge>
      </Row>
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Time Out Market</CardTitle>
            <CardDescription>Food hall by the river.</CardDescription>
          </CardHeader>
          <CardBody className="flex items-center gap-3">
            <Badge tone="success">Open at 12:30</Badge>
            <span className="tabular text-sm">€15 pp</span>
          </CardBody>
          <CardFooter>
            <Button size="sm" variant="outline">
              Details
            </Button>
            <Button size="sm" variant="ghost">
              Remove
            </Button>
          </CardFooter>
        </Card>
        <Card interactive>
          <CardBody className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <Avatar name="Maya Okafor" />
              <Avatar name="Jon" size="sm" />
              <Avatar name="Priya Raman" size="lg" />
              <Spinner size="sm" />
              <Spinner label="Checking hours" />
              <Kbd>⌘</Kbd>
              <Kbd>Z</Kbd>
            </div>
            <Separator label="or" />
            <Skeleton lines={3} />
          </CardBody>
        </Card>
      </div>
      <Progress label="Checking opening hours" value={9} max={14} showValue />
      <Progress label="Drafting your days" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Callout tone="info" title="Weather outlook">
          Beyond 14 days we show typical conditions.
        </Callout>
        <Callout tone="success" title="All stops verified">
          Hours checked for your dates.
        </Callout>
        <Callout
          tone="warning"
          title="Closed on Mondays"
          action={
            <Button size="sm" variant="outline">
              Move to Tuesday
            </Button>
          }
        >
          The Tile Museum is closed on 12 April.
        </Callout>
        <Callout tone="danger" title="Could not save" onDismiss={() => undefined}>
          Storage is full on this device.
        </Callout>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <EmptyState icon={<Heart />} title="No saved places" description="Tap the heart on any place." />
        <ErrorState
          message="The server did not answer in time."
          details="504 upstream_timeout (request 7f2a)"
          onRetry={() => toast.info('Retrying')}
        />
      </div>
      <LoadingBlock label="Loading your trips" />
      <div className="rounded-xl border border-border bg-surface px-4">
        <Collapsible title="Why this fits you" defaultOpen>
          <p className="text-sm text-muted-foreground">You liked markets and short walks on past trips.</p>
        </Collapsible>
        <Separator />
        <Collapsible title="Opening hours">
          <p className="tabular text-sm">Mon closed · Tue to Sun 10:00 to 18:00</p>
        </Collapsible>
      </div>
    </Section>
  );
}

function Overlays() {
  const dialog = useDisclosure();
  const sticky = useDisclosure();
  const right = useDisclosure();
  const bottom = useDisclosure();
  const [showMap, setShowMap] = useState(true);
  const [sort, setSort] = useState('time');
  return (
    <Section title="Overlays and navigation">
      <Row label="Dialogs and sheets">
        <Button variant="outline" onClick={dialog.onOpen}>
          Open dialog
        </Button>
        <Button variant="outline" onClick={sticky.onOpen}>
          Non-dismissable
        </Button>
        <Button variant="outline" onClick={right.onOpen}>
          Side sheet
        </Button>
        <Button variant="outline" onClick={bottom.onOpen}>
          Bottom sheet
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            void confirm({
              title: 'Delete this trip?',
              body: 'Lisbon, 12 to 15 April will be removed from this device.',
              confirmLabel: 'Delete trip',
              danger: true,
            }).then(
              (yes) =>
                yes &&
                toast.success('Trip deleted', {
                  action: { label: 'Undo', onClick: () => toast.info('Restored') },
                }),
            )
          }
        >
          confirm()
        </Button>
      </Row>
      <Row label="Popover, menu, tooltip">
        <Popover
          label="Filters"
          align="start"
          trigger={
            <Button variant="outline" leadingIcon={<Settings2 aria-hidden="true" />}>
              Popover
            </Button>
          }
        >
          {(close) => (
            <div className="flex flex-col gap-3">
              <Switch label="Open now" />
              <Switch label="Step-free" />
              <Button size="sm" onClick={close}>
                Done
              </Button>
            </div>
          )}
        </Popover>
        <Menu
          label="Stop actions"
          trigger={
            <IconButton label="More actions" variant="outline">
              <MoreHorizontal aria-hidden="true" />
            </IconButton>
          }
        >
          <MenuItem icon={<Copy aria-hidden="true" />} shortcut="⌘D">
            Duplicate
          </MenuItem>
          <MenuItem icon={<Download aria-hidden="true" />}>Export calendar</MenuItem>
          <MenuItem icon={<Lock aria-hidden="true" />} disabled>
            Lock time
          </MenuItem>
          <MenuCheckboxItem checked={showMap} onCheckedChange={setShowMap}>
            Show on map
          </MenuCheckboxItem>
          <MenuSeparator />
          <MenuRadioGroup label="Sort by" value={sort} onValueChange={setSort}>
            <MenuRadioItem value="time">Time</MenuRadioItem>
            <MenuRadioItem value="distance">Distance</MenuRadioItem>
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuItem icon={<Trash2 aria-hidden="true" />} danger>
            Remove stop
          </MenuItem>
        </Menu>
        <Tooltip content="Walking times are estimates">
          <Button variant="ghost" leadingIcon={<Info aria-hidden="true" />}>
            Hover or focus me
          </Button>
        </Tooltip>
      </Row>
      <Row label="Toasts">
        <Button variant="secondary" onClick={() => toast.success('Trip saved')}>
          Success
        </Button>
        <Button
          variant="secondary"
          onClick={() =>
            toast.error('Could not reach the server', {
              description: 'Your changes are kept on this device.',
            })
          }
        >
          Error
        </Button>
        <Button
          variant="secondary"
          onClick={() => toast.info('Stop removed', { action: { label: 'Undo', onClick: () => undefined } })}
        >
          With Undo
        </Button>
        <Button
          variant="secondary"
          onClick={() =>
            void toast.promise(new Promise((resolve) => window.setTimeout(resolve, 1500)), {
              loading: 'Checking hours…',
              success: 'All stops are open',
              error: 'Could not check hours',
            })
          }
        >
          Promise
        </Button>
      </Row>
      <Tabs defaultValue="plan">
        <TabList label="Trip sections">
          <Tab value="plan" icon={<LayoutList aria-hidden="true" />}>
            Plan
          </Tab>
          <Tab value="budget">Budget</Tab>
          <Tab value="packing">Packing list</Tab>
          <Tab value="notes" disabled>
            Notes
          </Tab>
        </TabList>
        <TabPanel value="plan">Your day-by-day plan.</TabPanel>
        <TabPanel value="budget">What the trip costs.</TabPanel>
        <TabPanel value="packing">What to bring.</TabPanel>
        <TabPanel value="notes">Notes.</TabPanel>
      </Tabs>

      <Dialog
        open={dialog.open}
        onOpenChange={dialog.setOpen}
        title="Rename trip"
        description="Only you see this name."
        footer={
          <>
            <Button variant="outline" onClick={dialog.onClose}>
              Cancel
            </Button>
            <Button onClick={dialog.onClose}>Save name</Button>
          </>
        }
      >
        <Field label="Name">
          <Input defaultValue="Spring in Lisbon" />
        </Field>
      </Dialog>
      <Dialog
        open={sticky.open}
        onOpenChange={sticky.setOpen}
        title="Finishing your plan"
        dismissable={false}
        size="sm"
        footer={<Button onClick={sticky.onClose}>Stop</Button>}
      >
        <Progress label="Checking travel times" />
      </Dialog>
      <Sheet
        open={right.open}
        onOpenChange={right.setOpen}
        title="Trip settings"
        footer={<Button onClick={right.onClose}>Done</Button>}
      >
        <div className="flex flex-col gap-4">
          <Field label="Name">
            <Input defaultValue="Spring in Lisbon" />
          </Field>
          <Switch label="Show estimates" defaultChecked />
        </div>
      </Sheet>
      <Sheet open={bottom.open} onOpenChange={bottom.setOpen} side="bottom" title="Add a stop">
        <Input aria-label="Search places" placeholder="Search places" />
      </Sheet>
    </Section>
  );
}

function Content() {
  return (
    <Section title="Content from elsewhere" description="Rendered without trusting it.">
      <Card>
        <CardBody>
          <MarkdownText>{markdownSample}</MarkdownText>
        </CardBody>
      </Card>
      <Card>
        <CardBody className="flex flex-col gap-2">
          <p className="eyebrow">SandboxedHtml</p>
          <SandboxedHtml html={chipsHtml} title="Search suggestions" minHeight={52} />
          <p className="text-sm">
            <ExternalLink href="https://www.visitlisboa.com/en">Official tourism site</ExternalLink>
          </p>
          <p className="text-sm">
            <ExternalLink href="/not-external">A relative address stays text</ExternalLink>
          </p>
        </CardBody>
      </Card>
    </Section>
  );
}

export function GalleryPage() {
  return (
    <Page>
      <PageHeader
        eyebrow="Development only"
        title="UI kit"
        description="Every component, in every variant."
      />
      <Foundations />
      <Actions />
      <Inputs />
      <Display />
      <Overlays />
      <Content />
    </Page>
  );
}
