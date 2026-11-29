import { canUseTreasury, type TreasuryAccess } from './treasury-access';

const SHOP = 'b-shop';
const HQ = 'b-hq';
const drawer = { id: 't-drawer', branchId: SHOP };
const safe = { id: 't-safe', branchId: HQ };

const access = (over: Partial<TreasuryAccess>): TreasuryAccess => ({
  unrestricted: false,
  rights: null,
  branchIds: [],
  defaultTreasuryId: null,
  ...over,
});

describe('canUseTreasury (gap #104)', () => {
  it('lets an Owner / system action use every treasury', () => {
    const owner = access({ unrestricted: true, branchIds: [SHOP], rights: new Map() });
    expect(canUseTreasury(owner, safe, 'withdraw')).toBe(true);
  });

  it('without rows: every treasury of the user’s branches, both ways', () => {
    const shopUser = access({ branchIds: [SHOP] });
    expect(canUseTreasury(shopUser, drawer, 'deposit')).toBe(true);
    expect(canUseTreasury(shopUser, drawer, 'withdraw')).toBe(true);
    expect(canUseTreasury(shopUser, safe, 'deposit')).toBe(false);
    expect(canUseTreasury(access({}), safe, 'withdraw')).toBe(true);
  });

  it('with rows: only the ticked treasuries, only the ticked rights', () => {
    const cashier = access({ rights: new Map([[drawer.id, { deposit: true, withdraw: false }]]) });
    expect(canUseTreasury(cashier, drawer, 'deposit')).toBe(true);
    expect(canUseTreasury(cashier, drawer, 'withdraw')).toBe(false);
    expect(canUseTreasury(cashier, drawer, 'any')).toBe(true);
    expect(canUseTreasury(cashier, safe, 'any')).toBe(false);
  });

  it('a ticked treasury outside the user’s branches stays closed', () => {
    const shopUser = access({ branchIds: [SHOP], rights: new Map([[safe.id, { deposit: true, withdraw: true }]]) });
    expect(canUseTreasury(shopUser, safe, 'deposit')).toBe(false);
  });
});
