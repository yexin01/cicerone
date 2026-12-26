import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExternalLink } from './ExternalLink.tsx';
import { GroundedText } from './GroundedText.tsx';
import { Markdown } from './Markdown.tsx';
import { SandboxedHtml } from './SandboxedHtml.tsx';
import { buildSandboxDocument } from './sandboxDocument.ts';
import { setThemePreference } from './theme.ts';
import { safeExternalUrl } from './url.ts';

const unsafe = [
  'javascript:alert(1)',
  'JavaScript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'vbscript:x',
  'file:///etc/passwd',
  'mailto:a@example.com',
  '/trips',
  'trips',
  '#top',
  '//evil.example',
  'http:evil.example',
  'https://user:pw@example.com',
  'https://exa\nmple.com',
  '',
];

describe('safeExternalUrl', () => {
  it.each(unsafe)('rejects %j', (value) => {
    expect(safeExternalUrl(value)).toBeNull();
  });

  it('accepts absolute http and https', () => {
    expect(safeExternalUrl(' https://example.com/a?b=1 ')?.href).toBe('https://example.com/a?b=1');
    expect(safeExternalUrl('HTTP://example.com')?.href).toBe('http://example.com/');
    expect(safeExternalUrl(42)).toBeNull();
  });
});

describe('Markdown', () => {
  it.each(['https://evil.example/?trip=x', 'javascript:alert(1)', '/trips', '//evil.example', 'trip.html'])(
    'keeps a link to %s as text',
    (href) => {
      const { container } = render(<Markdown>{`A [label](${href}) here`}</Markdown>);
      expect(container).toHaveTextContent('A label here');
      expect(container.querySelector('a')).toBeNull();
    },
  );

  it.each([
    'https://evil.example/x',
    '_https://evil.example/x_',
    '**www.evil.example**',
    '&#104;ttps://evil.example/x',
    'https\\://evil.example/x',
    'www&period;evil.example',
    '<https://evil.example/x>',
    'someone@evil.example',
    '[label][1]\n\n[1]: https://evil.example/x',
    '[label](\nhttps://evil.example/x)',
  ])('makes no link of an address, however it is spelled: %s', (text) => {
    const { container } = render(<Markdown>{text}</Markdown>);
    expect(container.querySelector('a, [href]')).toBeNull();
    expect(container).toHaveTextContent(/label|evil/);
  });

  it('never renders raw HTML', () => {
    const { container } = render(
      <Markdown>{`<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\nSafe <b>bold</b> <iframe src="https://evil.example"></iframe>`}</Markdown>,
    );
    expect(container.querySelector('img, script, iframe, b')).toBeNull();
    expect(container).toHaveTextContent('Safe bold');
  });

  it('shows the alt text instead of loading images, unless images are allowed', () => {
    const source = '![A tram](https://example.com/tram.jpg) ![x](javascript:alert(1))';
    const { container, rerender } = render(<Markdown>{source}</Markdown>);
    expect(container.querySelector('img')).toBeNull();
    expect(container).toHaveTextContent('A tram');

    rerender(<Markdown allowImages>{source}</Markdown>);
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'A tram' })).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('renders GFM tables and task lists, and keeps headings below the page level', () => {
    render(<Markdown>{'# Title\n\n| a |\n|---|\n| 1 |\n\n- [x] done\n- plain'}</Markdown>);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('heading', { level: 3, name: 'Title' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});

describe('GroundedText', () => {
  it('shows an answer with a link as it came back, with the address in sight', () => {
    const answer = 'Closed on **Monday**, see [the notice](https://museum.example/notice).';
    const { container } = render(<GroundedText text={answer} />);
    expect(container).toHaveTextContent(answer);
    expect(container.querySelector('a')).toBeNull();
  });
});

describe('ExternalLink', () => {
  it('shows where it goes and that it opens a new tab', () => {
    render(<ExternalLink href="https://www.visitlisboa.com/en">Tourist office</ExternalLink>);
    // jsdom has no layout, so it drops the spaces between the inline parts of the name
    const link = screen.getByRole('link', { name: /Tourist office\s*\(visitlisboa\.com\)\s*\(opens in/ });
    expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  });

  it('degrades to text for anything else', () => {
    render(<ExternalLink href="javascript:alert(1)">Click</ExternalLink>);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Click')).toBeInTheDocument();
  });
});

describe('SandboxedHtml', () => {
  const html = '<a href="https://www.google.com/search?q=x">x</a><script>window.parent.hacked=1</script>';
  const frame = () => screen.getByTitle<HTMLIFrameElement>('Search suggestions');

  it('is sandboxed without scripts or same-origin access', () => {
    render(<SandboxedHtml html={html} title="Search suggestions" minHeight={80} />);
    expect(frame()).toHaveAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
    expect(frame()).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(frame()).toHaveStyle({ height: '80px' });
    expect(frame().srcdoc).toContain(html);
    expect(frame().srcdoc).toContain('<base target="_blank">');
  });

  it('follows the theme', () => {
    render(<SandboxedHtml html={html} title="Search suggestions" />);
    expect(frame().srcdoc).toContain('name="color-scheme" content="light"');
    act(() => setThemePreference('dark'));
    expect(frame().srcdoc).toContain('name="color-scheme" content="dark"');
    act(() => setThemePreference('system'));
  });

  it('only writes literal colours into the frame stylesheet', () => {
    const document = buildSandboxDocument('<p></p>', 'light', {
      background: 'red;}</style><script>x</script>',
      foreground: ' #112233 ',
      link: 'url(https://evil.example)',
    });
    expect(document).not.toContain('<script>x');
    expect(document).not.toContain('evil.example');
    expect(document).toContain('color:#112233');
    expect(document).toContain('background:transparent');
  });
});
