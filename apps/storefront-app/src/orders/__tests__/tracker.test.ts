import { trackerPosition, trackerProgress } from '../tracker';

describe('order tracker', () => {
  it('maps every status to a step, cancelled and rejected stop it', () => {
    expect(trackerPosition('submitted')).toEqual({ step: 0, stopped: false });
    expect(trackerPosition('received')).toEqual({ step: 1, stopped: false });
    expect(trackerPosition('accepted').step).toBe(2);
    expect(trackerPosition('partially_delivered').step).toBe(2);
    expect(trackerPosition('delivered').step).toBe(3);
    expect(trackerPosition('invoiced').step).toBe(3);
    expect(trackerPosition('cancelled').stopped).toBe(true);
    expect(trackerPosition('rejected').stopped).toBe(true);
  });

  it('gives the progress bar share', () => {
    expect(trackerProgress('submitted')).toBe(0);
    expect(trackerProgress('accepted')).toBeCloseTo(2 / 3);
    expect(trackerProgress('invoiced')).toBe(1);
    expect(trackerProgress('rejected')).toBe(0);
  });
});
