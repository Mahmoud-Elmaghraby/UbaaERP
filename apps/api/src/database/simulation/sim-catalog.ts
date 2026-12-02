import { DEMO_CATEGORIES, DEMO_PRODUCTS, DEMO_SUPPLIERS, piecePrices, type DemoCategoryKey } from '../demo/demo-catalog';

/**
 * The simulated company's master data (owner's go-ahead 2026-12-02, sizes assumed by Claude for a distributor with
 * ~30M EGP a month): 400 items, 40 suppliers, 1,530 customers, 12 reps with vans, 3 trucks, 80 employees, 3 branches.
 * Deterministic: the same seed always builds the same company.
 */

export type BranchKey = 'hq' | 'giza' | 'alex';
export const BRANCHES: Record<BranchKey, { name: string; code: string; address: string; area: string[] }> = {
  hq: { name: 'المركز الرئيسي - العبور', code: 'HQ', address: 'المنطقة الصناعية - العبور', area: ['مدينة نصر', 'مصر الجديدة', 'العبور', 'شبرا', 'المعادي', 'حلوان', 'التجمع'] },
  giza: { name: 'فرع الجيزة', code: 'GIZA', address: 'شارع الهرم - الجيزة', area: ['الهرم', 'فيصل', 'الدقي', 'إمبابة', 'أكتوبر', 'الشيخ زايد'] },
  alex: { name: 'فرع الإسكندرية', code: 'ALEX', address: 'طريق المحمودية - الإسكندرية', area: ['سيدي بشر', 'العصافرة', 'المنشية', 'سموحة', 'العجمي', 'محرم بك'] },
};

export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SimProduct {
  code: string;
  name: string;
  brand: string;
  category: DemoCategoryKey;
  supplierIndex: number;
  /** Piece prices, piasters. */
  retail: number;
  wholesale: number;
  cost: number;
  perBox: number;
  boxesPerCarton: number;
  shelfMonths: number;
  /** How fast it sells (1 = average). */
  popularity: number;
}

export interface SimSupplier {
  name: string;
  contact: string;
  phone: string;
  terms: number;
}

export interface SimCustomer {
  name: string;
  area: string;
  branch: BranchKey;
  kind: 'wholesale' | 'retail';
  /** The rep (index) who visits a retail shop; wholesale customers buy through orders and delivery trips. */
  repIndex: number | null;
  phone: string;
}

export interface SimRep {
  code: string;
  name: string;
  branch: BranchKey;
  phone: string;
}

export interface SimEmployee {
  name: string;
  dept: string;
  job: string;
  branch: BranchKey;
  basic: number;
  /** 'rep' / 'driver' / 'accountant' / 'storekeeper' / other — what the simulation does with them. */
  role: 'rep' | 'driver' | 'accountant' | 'storekeeper' | 'staff';
  index: number;
}

const FIRST = ['محمد', 'أحمد', 'محمود', 'مصطفى', 'إبراهيم', 'علي', 'حسن', 'خالد', 'عمرو', 'طارق', 'كريم', 'ياسر', 'وليد', 'هاني', 'شريف', 'سامح', 'عادل', 'رامي', 'مينا', 'بيتر', 'إسلام', 'حازم', 'تامر', 'أيمن', 'سعيد', 'جمال', 'نادر', 'عصام', 'فتحي', 'رضا'];
const FEMALE = ['منى', 'سارة', 'نهى', 'دينا', 'رانيا', 'هبة', 'مروة', 'إيمان', 'شيماء', 'نادية'];
const LAST = ['عبد الحميد', 'السيد', 'عبد الله', 'فوزي', 'حسين', 'إبراهيم', 'سليمان', 'منصور', 'شاكر', 'جرجس', 'عثمان', 'الشافعي', 'رمضان', 'عبد الرحمن', 'زكي', 'لطفي', 'النجار', 'البنا', 'حمدي', 'سالم'];
const SHOP = ['سوبر ماركت', 'بقالة', 'ماركت', 'محل', 'كشك', 'هايبر', 'مخبز وحلواني', 'صيدلية ومستلزمات'];
const SHOP_NAME = ['الأمل', 'النور', 'الحرمين', 'السلام', 'الفتح', 'الرحمة', 'البركة', 'الهدى', 'المدينة', 'الصفا', 'الإخلاص', 'الحمد', 'التوحيد', 'الشروق', 'الزهراء', 'الأصدقاء', 'أولاد', 'الحاج', 'المصطفى', 'الياسمين'];
const FLAVORS = ['', 'بالبندق', 'بالكراميل', 'بالفراولة', 'باللوز', 'بجوز الهند', 'دبل'];
const SUPPLIER_PREFIX = ['الشركة المصرية', 'مصنع', 'شركة', 'مجموعة', 'الوكيل المعتمد', 'دار'];
const SUPPLIER_NAME = ['الصفوة', 'الدلتا', 'الأهرام', 'القاهرة', 'الإسكندرية', 'النيل', 'المنصورة', 'السادات', 'العاشر', 'الريف', 'البستان', 'الهلال', 'الملكة', 'الفارس', 'الجوهرة', 'المروج', 'السنابل'];

export function buildCatalog(seed = 20261001) {
  const rand = mulberry32(seed);
  const pick = <T>(items: T[]): T => items[Math.floor(rand() * items.length)]!;
  const phone = (prefix: string, n: number) => `${prefix}${String(10_000_000 + ((n * 7919) % 89_999_999)).padStart(8, '0')}`;

  // 5 national suppliers + 35 local factories / agents.
  const supplierKeys = Object.keys(DEMO_SUPPLIERS) as (keyof typeof DEMO_SUPPLIERS)[];
  const suppliers: SimSupplier[] = supplierKeys.map((k) => ({ ...DEMO_SUPPLIERS[k] }));
  while (suppliers.length < 40) {
    const i = suppliers.length;
    suppliers.push({
      name: `${pick(SUPPLIER_PREFIX)} ${pick(SUPPLIER_NAME)} للحلويات ${i}`,
      contact: `أ. ${pick(FIRST)} ${pick(LAST)}`,
      phone: phone('02', i),
      terms: pick([15, 30, 30, 45, 60]),
    });
  }

  // 400 items: the 60 real market items plus flavours / sizes of them, spread over all suppliers.
  const products: SimProduct[] = [];
  let n = 0;
  for (let round = 0; products.length < 400; round++) {
    for (const base of DEMO_PRODUCTS) {
      if (products.length >= 400) break;
      const flavour = FLAVORS[round % FLAVORS.length]!;
      const size = round >= FLAVORS.length ? ` (${round >= FLAVORS.length * 2 ? 'عائلي' : 'كبير'})` : '';
      const name = [base.name, flavour].filter(Boolean).join(' ') + size;
      if (products.some((p) => p.name === name)) continue;
      const scale = round >= FLAVORS.length ? 1.6 + rand() * 0.8 : 0.9 + rand() * 0.3;
      const prices = piecePrices({ ...base, retail: Math.max(2, Math.round(base.retail * scale)) });
      n += 1;
      const baseSupplier = supplierKeys.indexOf(base.supplier);
      products.push({
        code: `SIM-${String(n).padStart(4, '0')}`,
        name,
        brand: base.brand,
        category: base.category,
        // Real brands stay with their supplier; extra flavours often come from a local factory.
        supplierIndex: round === 0 || rand() < 0.5 ? baseSupplier : 5 + Math.floor(rand() * 35),
        retail: prices.retail,
        wholesale: prices.wholesale,
        cost: prices.cost,
        perBox: base.perBox,
        boxesPerCarton: base.boxesPerCarton,
        shelfMonths: base.shelfMonths,
        popularity: round === 0 ? 1.5 + rand() : 0.3 + rand(),
      });
    }
  }

  const reps: SimRep[] = [];
  const repBranches: BranchKey[] = ['hq', 'hq', 'hq', 'hq', 'hq', 'hq', 'giza', 'giza', 'giza', 'alex', 'alex', 'alex'];
  for (const [i, branch] of repBranches.entries()) {
    reps.push({ code: `REP-${String(i + 1).padStart(2, '0')}`, name: `${FIRST[i]!} ${LAST[(i * 3) % LAST.length]!}`, branch, phone: phone('010', 500 + i) });
  }

  // 1,500 retail shops on the reps' routes + 30 wholesale customers (supermarket chains, sub-distributors).
  const customers: SimCustomer[] = [];
  for (let i = 0; i < 1530; i++) {
    const wholesale = i < 30;
    const branch: BranchKey = wholesale ? (['hq', 'hq', 'giza', 'alex'] as BranchKey[])[i % 4]! : (repBranches[i % 12] as BranchKey);
    const repIndex = wholesale ? null : i % 12;
    const area = pick(BRANCHES[branch].area);
    customers.push({
      name: wholesale ? `${pick(['هايبر', 'سلسلة', 'موزع'])} ${pick(SHOP_NAME)} ${area} ${i + 1}` : `${pick(SHOP)} ${pick(SHOP_NAME)} ${area} ${i + 1}`,
      area,
      branch,
      kind: wholesale ? 'wholesale' : 'retail',
      repIndex,
      phone: phone('011', i),
    });
  }

  // 80 employees: 12 reps, 15 drivers (one per vehicle: the 12 vans and the 3 trucks — the driver is often not the
  // rep, owner 2026-11-30), 5 accountants, 9 storekeepers, the rest staff.
  const employees: SimEmployee[] = [];
  const add = (role: SimEmployee['role'], dept: string, job: string, branch: BranchKey, basic: number) => {
    const i = employees.length;
    const female = role === 'accountant' || (role === 'staff' && i % 4 === 0);
    employees.push({ name: `${female ? FEMALE[i % FEMALE.length]! : FIRST[(i * 7) % FIRST.length]!} ${LAST[(i * 11) % LAST.length]!} ${LAST[(i * 3 + 1) % LAST.length]!}`, dept, job, branch, basic, role, index: i });
  };
  for (const r of reps) employees.push({ name: r.name, dept: 'المبيعات والتوزيع', job: 'مندوب مبيعات', branch: r.branch, basic: 6500, role: 'rep', index: employees.length });
  for (let i = 0; i < 15; i++) add('driver', 'النقل والحركة', 'سائق', i < 9 ? 'hq' : i < 12 ? 'giza' : 'alex', 6000);
  for (let i = 0; i < 5; i++) add('accountant', 'الحسابات', i === 0 ? 'رئيس حسابات' : 'محاسب', 'hq', i === 0 ? 16000 : 9500);
  for (let i = 0; i < 9; i++) add('storekeeper', 'المخازن', 'أمين مخزن', (['hq', 'hq', 'hq', 'hq', 'hq', 'giza', 'giza', 'alex', 'alex'] as BranchKey[])[i]!, 7000);
  while (employees.length < 80) {
    const i = employees.length;
    add('staff', pick(['المخازن', 'الإدارة', 'خدمة العملاء', 'المبيعات والتوزيع']), pick(['عامل تحميل', 'إداري', 'خدمة عملاء', 'مشرف']), (['hq', 'hq', 'giza', 'alex'] as BranchKey[])[i % 4]!, 5000 + Math.floor(rand() * 4000));
  }

  return { suppliers, products, reps, customers, employees, categories: DEMO_CATEGORIES };
}

export type SimCatalog = ReturnType<typeof buildCatalog>;
