/**
 * A job link that works from anywhere, or '' when there is none to follow.
 *
 * Recommended-jobs cards carry site-relative links ("/job-listings-…"). On an
 * extension page or in chrome.tabs.create those resolve against the extension
 * itself, so they have to be anchored to Naukri. Anything but http(s) is
 * refused: these links are clickable on our own privileged pages.
 */
export function naukriUrl(raw: string | null | undefined): string {
  if (!raw?.trim()) return '';
  try {
    const u = new URL(raw.trim(), 'https://www.naukri.com');
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
  } catch {
    return '';
  }
}
