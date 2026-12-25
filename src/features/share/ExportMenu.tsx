// Walking-skeleton version: the sharing workstream (U7a) replaces this file and keeps the props.
import { CalendarPlus, Download, FileDown, Printer } from 'lucide-react';
import { useLocation } from 'wouter';
import { Button, Menu, MenuItem } from '../../components/ui/index.ts';
import { downloadCalendar, downloadTripFile } from './files.ts';

export function ExportMenu({ tripId }: { tripId: string }) {
  const [, navigate] = useLocation();
  return (
    <Menu
      label="Export"
      align="end"
      trigger={
        <Button variant="outline" size="sm" leadingIcon={<FileDown aria-hidden="true" className="size-4" />}>
          <span className="max-sm:sr-only">Export</span>
        </Button>
      }
    >
      <MenuItem icon={<CalendarPlus aria-hidden="true" />} onSelect={() => downloadCalendar(tripId)}>
        Calendar (.ics)
      </MenuItem>
      <MenuItem icon={<Download aria-hidden="true" />} onSelect={() => downloadTripFile(tripId)}>
        Trip file (.json)
      </MenuItem>
      <MenuItem icon={<Printer aria-hidden="true" />} onSelect={() => navigate(`/trip/${tripId}/print`)}>
        Print or save as PDF
      </MenuItem>
    </Menu>
  );
}
