import { orderIdFromNotification, pushUnavailable } from '../push-logic';

const ID = '6f1c3c1e-4c39-4d0a-9a51-1f0f6f9b2f10';

describe('orderIdFromNotification', () => {
  it('reads the order of an order-status notification only', () => {
    expect(orderIdFromNotification({ type: 'order_status', orderId: ID, status: 'accepted' })).toBe(ID);
    expect(orderIdFromNotification({ type: 'promo', orderId: ID, status: 'x' })).toBeNull();
    expect(orderIdFromNotification({ type: 'order_status', orderId: 'nope', status: 'x' })).toBeNull();
    expect(orderIdFromNotification(undefined)).toBeNull();
  });
});

describe('pushUnavailable', () => {
  it('needs a native build with an Expo project id; Expo Go on Android cannot receive', () => {
    expect(pushUnavailable({ os: 'web', expoGo: false, projectId: 'p' })).toBe('web');
    expect(pushUnavailable({ os: 'android', expoGo: true, projectId: 'p' })).toBe('expo_go_android');
    expect(pushUnavailable({ os: 'ios', expoGo: true, projectId: 'p' })).toBeNull();
    expect(pushUnavailable({ os: 'android', expoGo: false, projectId: null })).toBe('no_project_id');
    expect(pushUnavailable({ os: 'android', expoGo: false, projectId: 'p' })).toBeNull();
  });
});
