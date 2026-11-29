import { SwipeTrack } from './swipe-track';

const pointer = (x: number, timeStamp: number, y = 0) => ({ clientX: x, clientY: y, timeStamp, target: null, pointerId: 1 }) as unknown as PointerEvent;

describe('SwipeTrack', () => {
  let turns: number[];
  let track: SwipeTrack;

  beforeEach(() => {
    turns = [];
    track = new SwipeTrack((direction) => turns.push(direction));
  });

  it('follows the pointer and turns forward after a long drag to the left', () => {
    track.down(pointer(300, 0));
    track.move(pointer(200, 500));
    expect(track.dragging()).toBe(true);
    expect(track.dragX()).toBe(-100);
    track.up(pointer(200, 1000));
    expect(turns).toEqual([1]);
    expect(track.suppressClick).toBe(true);
  });

  it('turns back on a quick short flick to the right', () => {
    track.down(pointer(100, 0));
    track.move(pointer(130, 20));
    track.up(pointer(130, 30));
    expect(turns).toEqual([-1]);
  });

  it('snaps back after a short slow drag or a vertical move', () => {
    track.down(pointer(100, 0));
    track.move(pointer(130, 500));
    track.up(pointer(130, 1000));
    track.down(pointer(100, 0, 0));
    track.up(pointer(170, 1000, 200));
    expect(turns).toEqual([]);
    expect(track.dragX()).toBe(0);
    expect(track.animated()).toBe(true);
  });

  it('snaps back on a flick against the drag direction', () => {
    track.down(pointer(300, 0));
    track.move(pointer(260, 500));
    track.move(pointer(280, 510));
    track.up(pointer(280, 515));
    expect(turns).toEqual([]);
  });

  it('allows clicks again right after the drag', () => {
    vi.useFakeTimers();
    track.down(pointer(300, 0));
    track.move(pointer(200, 500));
    track.up(pointer(200, 1000));
    expect(track.suppressClick).toBe(true);
    vi.runAllTimers();
    expect(track.suppressClick).toBe(false);
    vi.useRealTimers();
  });
});
