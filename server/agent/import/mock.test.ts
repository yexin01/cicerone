import { describe, expect, it } from 'vitest';
import { createTestDeps } from '../../testing.ts';
import { importBooking } from './booking.ts';

const stayOf = async (text: string) => {
  const result = await importBooking(createTestDeps(), { text }, new AbortController().signal);
  return result.items?.find((item) => item.kind === 'stay');
};

describe('the demo reader on a hotel confirmation', () => {
  it('does not take the dates for the address', async () => {
    const stay = await stayOf('Hotel Eden, check-in 5 March 2027, check-out 8 March 2027');
    expect(stay).toMatchObject({ name: 'Hotel Eden', checkIn: '2027-03-05', checkOut: '2027-03-08' });
    expect(stay).not.toHaveProperty('address');
  });

  it('ends an address where the dates begin', async () => {
    const stay = await stayOf('Hotel Eden, Via Ludovisi 49, Rome, check-in 5 March 2027');
    expect(stay).toMatchObject({ address: 'Via Ludovisi 49, Rome' });
  });

  it('does the same for a line that says it is the address', async () => {
    const stay = await stayOf('Your stay\nAddress: Via Ludovisi 49; arrival 5 March 2027');
    expect(stay).toMatchObject({ address: 'Via Ludovisi 49' });
  });
});
