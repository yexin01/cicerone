import {
  CalendarPlus,
  ClipboardCopy,
  Download,
  FileDown,
  FileText,
  Globe,
  MapPinned,
  Printer,
} from 'lucide-react';
import { useId, useState } from 'react';
import { useLocation } from 'wouter';
import {
  Button,
  DialogUnavailable,
  Menu,
  MenuItem,
  MenuSeparator,
  onDemand,
  toast,
} from '../../components/ui/index.ts';
import { useTrip, useTripMeta, useTripsStore } from '../../lib/stores/trips.ts';
import { useDistanceUnits } from '../../lib/stores/ui.ts';
import { copyText } from './model/clipboard.ts';
import { downloadFile, type FileContent } from './model/download.ts';
import { backupFile, calendarFile, geoAvailability, markdownFile, planText } from './model/exportFiles.ts';
import { privateInText } from './model/privacy.ts';
import { requestPrint } from './model/printRequest.ts';

const MapsDialog = onDemand(() => import('./export/MapsDialog.tsx').then((m) => m.MapsDialog), {
  Unavailable: DialogUnavailable,
});
const MapFilesDialog = onDemand(() => import('./export/MapFilesDialog.tsx').then((m) => m.MapFilesDialog), {
  Unavailable: DialogUnavailable,
});

const listed = new Intl.ListFormat('en', { type: 'conjunction' });

/** Text in a menu that is not an item; items it explains point at it. */
function Note({ id, children }: { id: string; children: string }) {
  return (
    <div id={id} role="presentation" className="max-w-64 px-2.5 py-1.5 text-caption text-muted-foreground">
      {children}
    </div>
  );
}

function save(file: FileContent, hint?: string): void {
  downloadFile(file);
  toast.success(`Downloaded ${file.name}`, hint ? { description: hint } : undefined);
}

export function ExportMenu({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const borrowed = useTripMeta(tripId)?.ephemeral === true;
  const sentId = useTripsStore((s) => s.ephemeralSources[tripId]?.source.id);
  const units = useDistanceUnits();
  const [, navigate] = useLocation();
  const [dialog, setDialog] = useState<'maps' | 'files' | null>(null);
  const noteId = useId();
  const footId = useId();
  if (!trip) return null;

  const { stops, placed, fromGoogle } = geoAvailability(trip);
  const empty = stops === 0;
  const noMapFiles = !empty && placed === 0;

  const copy = async () => {
    const told = borrowed ? [] : privateInText(trip);
    if (await copyText(planText(trip, units))) {
      toast.success('Plan copied', {
        description:
          told.length > 0
            ? `It includes ${listed.format(told)}. To send the plan without that, use Share.`
            : 'Paste it into notes, mail or a chat.',
      });
    } else {
      save(markdownFile(trip, units), 'This browser did not allow copying, so here is the file instead.');
    }
  };

  return (
    <>
      <Menu
        label="Export"
        align="end"
        trigger={
          <Button
            variant="outline"
            size="sm"
            leadingIcon={<FileDown aria-hidden="true" className="size-4" />}
          >
            <span className="max-sm:sr-only">Export</span>
          </Button>
        }
      >
        <MenuItem
          icon={<CalendarPlus aria-hidden="true" />}
          disabled={empty}
          aria-describedby={footId}
          onSelect={() =>
            void calendarFile(trip, sentId).then((file) =>
              save(file, 'Open it to add the stops to your calendar.'),
            )
          }
        >
          Calendar (.ics)
        </MenuItem>
        <MenuItem
          icon={<MapPinned aria-hidden="true" />}
          disabled={empty}
          aria-describedby={noMapFiles ? noteId : undefined}
          onSelect={() => setDialog('maps')}
        >
          Google Maps day by day…
        </MenuItem>
        {noMapFiles ? (
          <Note id={noteId}>
            {fromGoogle > 0
              ? 'Locations from Google Maps may not be saved to map files: use the day links above.'
              : 'No stop has a location yet, so there are no map files to make.'}
          </Note>
        ) : (
          <MenuItem icon={<Globe aria-hidden="true" />} disabled={empty} onSelect={() => setDialog('files')}>
            GPX, KML or GeoJSON…
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem
          icon={<ClipboardCopy aria-hidden="true" />}
          aria-describedby={footId}
          onSelect={() => void copy()}
        >
          Copy as text
        </MenuItem>
        <MenuItem
          icon={<FileText aria-hidden="true" />}
          aria-describedby={footId}
          onSelect={() => save(markdownFile(trip, units))}
        >
          Text file (.md)
        </MenuItem>
        <MenuItem
          icon={<Download aria-hidden="true" />}
          aria-describedby={footId}
          onSelect={() => save(backupFile(trip), 'A backup of this trip. My trips can restore it.')}
        >
          Trip file (.json)
        </MenuItem>
        <MenuItem
          icon={<Printer aria-hidden="true" />}
          aria-describedby={footId}
          onSelect={() => {
            requestPrint(tripId);
            navigate(`/trip/${tripId}/print`);
          }}
        >
          Print or save as PDF
        </MenuItem>
        <MenuSeparator />
        <Note id={footId}>
          {empty
            ? 'Add a stop to make a calendar or map files.'
            : borrowed
              ? 'Files and printouts hold what the sender shared.'
              : 'Text, files and printouts keep your notes and bookings. To send the plan without them, use Share.'}
        </Note>
      </Menu>
      {dialog === 'maps' ? <MapsDialog trip={trip} onClose={() => setDialog(null)} /> : null}
      {dialog === 'files' ? <MapFilesDialog trip={trip} onClose={() => setDialog(null)} /> : null}
    </>
  );
}
