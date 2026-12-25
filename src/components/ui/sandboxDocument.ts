export interface SandboxColors {
  background: string;
  foreground: string;
  link: string;
}

const HEX = /^#[0-9a-f]{3,8}$|^transparent$/i;

/** Only literal colours may be written into the frame's stylesheet. */
function color(value: string, fallback: string): string {
  return HEX.test(value.trim()) ? value.trim() : fallback;
}

/** The complete document shown by `SandboxedHtml`. Links open in a new tab. */
export function buildSandboxDocument(html: string, theme: 'light' | 'dark', colors: SandboxColors): string {
  const background = color(colors.background, 'transparent');
  const foreground = color(colors.foreground, theme === 'dark' ? '#edeff3' : '#171a21');
  const link = color(colors.link, theme === 'dark' ? '#849fff' : '#2447d1');
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="color-scheme" content="${theme}">`,
    '<base target="_blank">',
    '<style>',
    `html,body{margin:0;padding:0;background:${background};color:${foreground};`,
    'font:14px/1.4 ui-sans-serif,system-ui,sans-serif}',
    `a{color:${link}}`,
    '</style></head><body>',
    html,
    '</body></html>',
  ].join('');
}
