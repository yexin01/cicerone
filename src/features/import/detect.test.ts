import { describe, expect, it } from 'vitest';
import { asLink, describeDetected, detect, MAX_LINKS, readShareParams, sharedInputs } from './detect.ts';
import { platformNote, readLimit } from './platforms.ts';

const kinds = (value: string) => detect(value).inputs.map((input) => input.kind);

describe('asLink', () => {
  it('accepts web addresses, with or without the scheme', () => {
    expect(asLink(' https://blog.example/rome ')).toBe('https://blog.example/rome');
    expect(asLink('www.blog.example')).toBe('https://www.blog.example');
    expect(asLink('vm.tiktok.com/abc')).toBe('https://vm.tiktok.com/abc');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'http://user:secret@example.com/',
    'https:example.com',
    'Trattoria Da Enzo',
    'e.g.',
    `https://example.com/${'a'.repeat(2000)}`,
  ])('refuses %s', (value) => {
    expect(asLink(value)).toBeNull();
  });
});

describe('detect', () => {
  it('reads each pasted link on its own, once, and keeps the overflow', () => {
    const links = Array.from({ length: MAX_LINKS + 2 }, (_, i) => `https://blog.example/${i}`);
    const { inputs, rest } = detect([...links, links[0]].join('\n'));
    expect(inputs).toHaveLength(MAX_LINKS);
    expect(rest.split('\n')).toEqual(links.slice(MAX_LINKS));
  });

  it('reads any number of map links as one list, beside the pages', () => {
    const maps = Array.from({ length: 30 }, (_, i) => `https://maps.app.goo.gl/a${i}`);
    const blog = 'https://blog.example/rome';
    const all = detect([maps[0], blog, ...maps.slice(1)].join('\n'));
    expect(all).toEqual({
      inputs: [
        { kind: 'text', text: maps.join('\n') },
        { kind: 'link', url: blog },
      ],
      rest: '',
    });
    expect(describeDetected(all)).toBe(
      'Will read the map links as one list, and each other link on its own.',
    );
    const two = 'https://goo.gl/maps/a\nhttps://www.google.com/maps/place/Pantheon';
    expect(describeDetected(detect(two))).toBe('Will read the places behind these map links.');
    // one alone is a link like any other
    expect(kinds(maps[0]!)).toEqual(['link']);
  });

  it('keeps the words beside a map link: they may name the place', () => {
    const shared = 'Pantheon\nhttps://maps.app.goo.gl/abc';
    expect(detect(shared)).toEqual({ inputs: [{ kind: 'text', text: shared }], rest: '' });
    expect(describeDetected(detect(shared))).toBe('Will read your text and the map links in it.');
  });

  it('takes a link as it was copied, brackets and apostrophes included', () => {
    const page = "https://en.wikipedia.org/wiki/St_Peter's_Basilica_(Rome)";
    expect(detect(`This one (${page}).`).inputs).toEqual([{ kind: 'link', url: page }]);
    expect(detect(`'${page}'`).inputs).toEqual([{ kind: 'link', url: page }]);
  });

  it('reads the page when the words around a link are only sharing chatter', () => {
    expect(detect('Look at this! https://blog.example/rome.')).toEqual({
      inputs: [{ kind: 'link', url: 'https://blog.example/rome' }],
      rest: '',
    });
  });

  it('keeps a real note as text, with the link as its source', () => {
    const note =
      'Friend says: go to Da Enzo for carbonara, then walk up to the Orange Garden at sunset, ' +
      'and skip the queue at the keyhole. https://blog.example/rome';
    expect(detect(note).inputs).toEqual([
      { kind: 'text', text: note, sourceUrl: 'https://blog.example/rome' },
    ]);
  });

  it('keeps a caption pasted with a link to a post behind a login wall', () => {
    expect(kinds('Da Enzo al 29, Rome https://www.instagram.com/p/abc')).toEqual(['text']);
    expect(kinds('https://www.instagram.com/p/abc')).toEqual(['link']);
  });

  it('leaves map files and CSV exports whole, whatever links they hold', () => {
    expect(kinds('<kml><Document><Placemark><name>A</name></Placemark></Document></kml>')).toEqual(['text']);
    expect(detect('Title,Note,URL\nDa Enzo,,https://maps.google.com/?q=x').inputs).toEqual([
      { kind: 'text', text: 'Title,Note,URL\nDa Enzo,,https://maps.google.com/?q=x' },
    ]);
    const italian = 'Voglio andarci\n\nTitolo,Nota,URL\nDa Enzo,,https://maps.google.com/?q=x\nRoscioli,,';
    expect(detect(italian).inputs).toEqual([{ kind: 'text', text: italian }]);
  });
});

describe('hostile text', () => {
  it('does not stall on a link trailed by a very long run of punctuation', () => {
    const text = `look http://a.io/${'.'.repeat(100_000)}a and http://b.io/${')'.repeat(50_000)}`;
    const started = performance.now();
    expect(detect(text).inputs).toHaveLength(1);
    // linear work takes milliseconds; the backtracking pattern took about ten seconds
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('platformNote', () => {
  it.each([
    ['https://www.instagram.com/reel/1', 'login_wall'],
    ['https://fb.watch/x', 'login_wall'],
    ['https://www.threads.net/@a/post/1', 'login_wall'],
    ['https://vm.tiktok.com/x', 'partial'],
    ['https://youtu.be/x', 'partial'],
    ['https://www.booking.com/hotel/it/x.html', 'partial'],
    ['https://www.google.com/maps/placelists/list/abc', 'maps_export'],
    ['https://www.google.com/maps/@41.9,12.5,14z/data=!4m3!11m2!2sAbC!3e3', 'maps_export'],
    ['https://www.google.com/maps/d/u/0/viewer?mid=1AbC&ll=41.9,12.5&z=12', 'maps_export'],
  ])('%s is %s', (address, kind) => {
    expect(platformNote(address)?.kind).toBe(kind);
  });

  it('repeats on a result only the limits that no one else reports there', () => {
    expect(readLimit('https://vm.tiktok.com/x')).toContain('not the video');
    expect(readLimit('https://www.reddit.com/r/rome')).toContain('not the comments');
    expect(readLimit('https://youtu.be/x')).toBeUndefined();
    expect(readLimit('https://www.instagram.com/reel/1')).toBeUndefined();
    expect(readLimit('https://blog.example/rome')).toBeUndefined();
  });

  it('says nothing about one place that was opened from a saved list', () => {
    const place =
      'https://www.google.com/maps/place/Da+Enzo+al+29/@41.88,12.47,17z/data=!4m9!1m2!11m1!2sAbC!3m5!1s0x1:0x2!8m2!3d41.8879!4d12.4776';
    expect(platformNote(place)).toBeNull();
  });

  it('says nothing about ordinary pages, and is not fooled by look-alike hosts', () => {
    expect(platformNote('https://blog.example/instagram.com')).toBeNull();
    expect(platformNote('https://notinstagram.com/p/1')).toBeNull();
  });
});

describe('shared into the app', () => {
  it('reads a link that arrives in the text field, as most apps send it', () => {
    const shared = sharedInputs(readShareParams('?title=Video&text=https%3A%2F%2Fvm.tiktok.com%2Fx'));
    expect(shared).toEqual({ inputs: [{ kind: 'link', url: 'https://vm.tiktok.com/x' }] });
  });

  it('does not open anything that is not a web address, and says so', () => {
    const shared = sharedInputs(readShareParams('?url=javascript%3Aalert(1)'));
    expect(shared.inputs).toEqual([]);
    expect(shared.problem).toContain('javascript:alert(1)');
    expect(sharedInputs(readShareParams(`?url=https://example.com/${'a'.repeat(3000)}`)).inputs).toEqual([]);
  });

  it('keeps the words shared next to a link', () => {
    const shared = sharedInputs({
      url: 'https://www.instagram.com/p/abc',
      text: 'Three places for gelato near the Pantheon',
    });
    expect(shared.inputs).toEqual([
      {
        kind: 'text',
        text: 'Three places for gelato near the Pantheon\nhttps://www.instagram.com/p/abc',
        sourceUrl: 'https://www.instagram.com/p/abc',
      },
    ]);
  });

  it('drops control characters and caps what is read', () => {
    expect(readShareParams('?text=a%00b%07c%0Ad')).toEqual({ text: 'abc\nd' });
    expect(readShareParams(`?text=${'x'.repeat(250_000)}`).text).toHaveLength(200_000);
  });
});
