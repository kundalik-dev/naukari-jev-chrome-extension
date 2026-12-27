import type { Settings } from './types.ts';

export interface Identity { name: string; detail: string; initials: string }

/**
 * Who the sidebar says you are, read from the profile you already wrote: the
 * first Markdown heading, and the parsed title and location. Null when there
 * is no profile yet.
 */
export function identityOf(s: Pick<Settings, 'profileMarkdown' | 'profileJson'>): Identity | null {
  const heading = /^#[ \t]+(.+)$/m.exec(s.profileMarkdown)?.[1]?.trim() ?? '';
  const p = s.profileJson;
  if (!heading && !p) return null;

  const name = heading || 'Your profile';
  const words = name.split(/\s+/).filter((w) => /^\p{L}/u.test(w));
  const picked = words.length > 1 ? [words[0]!, words[words.length - 1]!] : words;
  return {
    name,
    detail: [p?.currentTitle, p?.baseLocation].filter(Boolean).join(' · ')
      || (p ? 'Profile ready' : 'Not parsed yet'),
    initials: picked.map((w) => [...w][0]!.toUpperCase()).join('') || '?',
  };
}
