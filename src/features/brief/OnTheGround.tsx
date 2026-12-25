/** Where to base yourself, how to move about, what to watch for and how to behave. */

import type { DestinationBrief } from '../../../shared/schemas.ts';
import { Lines, Section } from './Section.tsx';

function Tips({ title, items }: { title: string; items: string[] | undefined }) {
  if (!items?.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="eyebrow text-muted-foreground">{title}</h4>
      <ul className="flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground">
        {items.map((item, i) => (
          <li key={`${i} ${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function OnTheGround({
  id,
  brief,
  pending,
}: {
  id: string;
  brief: DestinationBrief | undefined;
  pending: boolean;
}) {
  return (
    <Section id={id} title="On the ground">
      {pending ? <Lines count={6} label="Writing local advice" /> : null}
      {brief?.bestAreas?.length ? (
        <div className="flex flex-col gap-1.5">
          <h4 className="eyebrow text-muted-foreground">Best areas</h4>
          <ul className="flex flex-col gap-1.5">
            {brief.bestAreas.map((area) => (
              <li key={area.name}>
                <span className="font-semibold">{area.name}.</span> {area.why}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Tips title="Getting around" items={brief?.transportTips} />
      <Tips title="Safety" items={brief?.safetyTips} />
      <Tips title="Etiquette" items={brief?.etiquette} />
    </Section>
  );
}
