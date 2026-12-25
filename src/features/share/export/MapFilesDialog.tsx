/** The stops as files for other map apps and devices. */

import { Download } from 'lucide-react';
import { useState } from 'react';
import { Button, Callout, Dialog } from '../../../components/ui/index.ts';
import { countLabel } from '../../../lib/trip/labels.ts';
import type { Itinerary } from '../../../../shared/schemas.ts';
import { downloadFile } from '../model/download.ts';
import { geoAvailability, geoFile, type GeoFormat } from '../model/exportFiles.ts';

const FORMATS: Array<[GeoFormat, string, string]> = [
  ['gpx', 'GPX', 'GPS devices and hiking apps such as Komoot or OsmAnd.'],
  ['kml', 'KML', 'Google Earth and Google My Maps, with a folder per day.'],
  ['geojson', 'GeoJSON', 'Mapping tools and developers.'],
];

export function MapFilesDialog({ trip, onClose }: { trip: Itinerary; onClose: () => void }) {
  const { stops, skipped, fromGoogle } = geoAvailability(trip);

  // Said in the dialog: a toast would lie over the next button on a phone.
  const [done, setDone] = useState('');

  const download = (format: GeoFormat) => {
    const file = geoFile(trip, format);
    downloadFile(file);
    const left = file.skipped > 0 ? ` ${countLabel(file.skipped, 'stop')} without a location skipped.` : '';
    setDone(`Downloaded ${file.name}.${left}`);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Files for map apps"
      description="Your stops as points on a map, day by day."
    >
      <div className="flex flex-col gap-4 text-sm">
        {skipped > 0 ? (
          <Callout tone="info">
            {skipped} of {countLabel(stops, 'stop')} {skipped === 1 ? 'has' : 'have'} no location that can go
            into a file and will be left out.
            {fromGoogle > 0
              ? ' Locations from Google Maps may not be saved to files; the Google Maps day links have them all.'
              : ''}
          </Callout>
        ) : null}
        <ul className="flex flex-col divide-y divide-border">
          {FORMATS.map(([format, label, use]) => (
            <li key={format} className="flex items-center justify-between gap-4 py-2.5">
              <p className="text-muted-foreground">
                <span className="block font-semibold text-foreground">{label}</span>
                {use}
              </p>
              <Button
                variant="outline"
                size="sm"
                className="touch-target shrink-0"
                leadingIcon={<Download aria-hidden="true" className="size-4" />}
                aria-label={`Download ${label}`}
                onClick={() => download(format)}
              >
                Download
              </Button>
            </li>
          ))}
        </ul>
        {/* Stays mounted, so that the change is announced. */}
        <p role="status" className="text-caption font-medium text-success empty:hidden">
          {done}
        </p>
      </div>
    </Dialog>
  );
}
