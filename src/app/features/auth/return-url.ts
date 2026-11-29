// Where to go after the login: only paths inside the app, never another site
export const DEFAULT_PAGE = '/calendar';

export function safeReturnUrl(url: string | null | undefined): string {
  if (!url || !url.startsWith('/') || /^\/[\/\\]|^\/%(2f|5c)/i.test(url) || /\s/.test(url)) return DEFAULT_PAGE;
  if (url === '/' || /^\/(login|signup)([/?#]|$)/i.test(url)) return DEFAULT_PAGE;
  return url;
}
