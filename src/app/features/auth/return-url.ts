// Where to go after the login: only paths inside the app, never another site
export const DEFAULT_PAGE = '/calendar';

export function safeReturnUrl(url: string | null | undefined): string {
  if (!url || !url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return DEFAULT_PAGE;
  if (url === '/' || url.startsWith('/login') || url.startsWith('/signup')) return DEFAULT_PAGE;
  return url;
}
