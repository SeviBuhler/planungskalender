import { routes } from './app.routes';

describe('routes', () => {
  it('sends unknown or outdated links to the calendar instead of a blank page', () => {
    const last = routes[routes.length - 1];
    expect(last.path).toBe('**');
    expect(last.redirectTo).toBe('calendar');
  });
});
