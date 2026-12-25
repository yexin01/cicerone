import { Switch } from '../../../components/ui/index.ts';
import type { ShareOptions } from '../../../../shared/share.ts';
import { bookingSummary, notesSummary, paidSummary, type PrivateContents } from '../model/privacy.ts';

export function PrivacyChoices({
  found,
  options,
  onChange,
}: {
  found: PrivateContents;
  options: ShareOptions;
  onChange: (options: ShareOptions) => void;
}) {
  const choices: Array<[keyof ShareOptions, string, string]> = [
    ['includeLogistics', 'Booking details and where you stay', bookingSummary(found)],
    ['includeNotes', 'Your notes', notesSummary(found)],
    ['includeCosts', 'What you paid and your budget', paidSummary(found)],
  ];
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="eyebrow mb-3">Also include</legend>
      {choices.map(([key, label, description]) => (
        <Switch
          key={key}
          label={label}
          description={description}
          checked={options[key] === true}
          onCheckedChange={(on) => onChange({ ...options, [key]: on })}
        />
      ))}
      <p className="text-caption text-muted-foreground">
        Always left out: saved places, your travel preferences, likes and dislikes, and map data from Google.
        Notes and booking codes are found by their wording, so check the preview.
      </p>
    </fieldset>
  );
}
