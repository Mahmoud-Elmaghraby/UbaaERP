import { BRANCHES, type BranchKey, type SimCatalog } from './sim-catalog';
import type { SimApiClient } from './sim-api-client';

/**
 * Master data of the simulated company, through the API: settings and activity switches, branches, warehouses and the
 * reps' vans, treasuries (cash boxes, banks, the reps' boxes, the drivers' custodies), 400 items with box / carton units,
 * suppliers, customers, reps with their logins and commission plan, 80 employees with salaries, the five accountants'
 * logins, 15 vehicles with their drivers, renewals and the rented ones' contracts. Everything the daily run needs is
 * returned as ids and saved by the command, so the daily run can resume later.
 */
export interface SimIds {
  units: { piece: string; box: string; carton: string };
  branches: Record<BranchKey, string>;
  warehouses: Record<BranchKey, string>;
  vans: string[];
  treasuries: { cash: Record<BranchKey, string>; bank: string; bank2: string; repBoxes: string[]; driverCustody: string[] };
  expense: Record<string, string>;
  walkIn: string;
  wholesaleList: string;
  products: { variantId: string; productId: string }[];
  suppliers: string[];
  stations: string[];
  workshops: string[];
  lessor: string;
  reps: { id: string; userId: string; email: string; employeeId: string }[];
  customers: string[];
  employees: string[];
  accountants: { userId: string; email: string }[];
  drivers: { employeeId: string; userId: string; email: string }[];
  vehicles: { id: string; warehouseId: string | null; driverIndex: number; rented: boolean; branch: BranchKey }[];
  commissionPlan: string;
}

export const SIM_PASSWORD = 'Sim@2026pass';
const CUR = 'EGP';
const money = (minor: number) => ({ amountMinorUnits: String(Math.round(minor)), currency: CUR });

export async function setUpCompany(api: SimApiClient, cat: SimCatalog, schema: string, log: (s: string) => void): Promise<SimIds> {
  const ids = {} as SimIds;

  log('settings and activity switches');
  await api.patch('/settings', {
    companyName: 'شركة العمدة لتوزيع الحلويات والشوكولاتة (محاكاة)',
    address: 'المنطقة الصناعية - مدينة العبور - القاهرة',
    phone: '0244880000',
    email: 'info@alomda-sim.local',
    commercialRegister: '123456',
  });
  for (const rule of await api.get<{ id: string; isActive: boolean }[]>('/tax-rules')) {
    if (rule.isActive) await api.patch(`/tax-rules/${rule.id}`, { isActive: false });
  }
  const toggles: Record<string, boolean> = {
    accounting: true,
    'sales.quotations': false,
    'sales.sales_orders': true,
    'sales.deliveries': true,
    'purchases.rfq': false,
    'purchases.supplier_quotations': false,
    'purchases.purchase_orders': false,
    'purchases.goods_receipts': false,
    'sales.reps': true,
    'sales.vans': true,
    cheques: true,
    hr: true,
    fleet: true,
    fixed_assets: true,
    pos: false,
  };
  for (const [key, enabled] of Object.entries(toggles)) await api.patch(`/feature-toggles/${encodeURIComponent(key)}`, { enabled });
  await api.login(); // the token carries the switches

  const units = await api.get<{ id: string; name: string }[]>('/units-of-measure');
  const unit = async (name: string) => units.find((u) => u.name === name)?.id ?? (await api.post<{ id: string }>('/units-of-measure', { name, symbol: name })).id;
  ids.units = { piece: await unit('قطعة'), box: await unit('علبة'), carton: await unit('كرتونة') };

  log('branches, warehouses, vans, treasuries');
  const existing = await api.get<{ id: string; isMain: boolean }[]>('/branches');
  const main = existing.find((b) => b.isMain)!;
  await api.patch(`/branches/${main.id}`, { name: BRANCHES.hq.name, code: BRANCHES.hq.code, address: BRANCHES.hq.address });
  ids.branches = {
    hq: main.id,
    giza: (await api.post<{ id: string }>('/branches', { name: BRANCHES.giza.name, code: BRANCHES.giza.code, address: BRANCHES.giza.address })).id,
    alex: (await api.post<{ id: string }>('/branches', { name: BRANCHES.alex.name, code: BRANCHES.alex.code, address: BRANCHES.alex.address })).id,
  };
  const wh = (name: string, code: string, branchId: string) => api.post<{ id: string }>('/warehouses', { name, code, branchId }).then((w) => w.id);
  ids.warehouses = {
    hq: await wh('المخزن الرئيسي - العبور', 'WH-HQ', ids.branches.hq),
    giza: await wh('مخزن الجيزة', 'WH-GIZA', ids.branches.giza),
    alex: await wh('مخزن الإسكندرية', 'WH-ALEX', ids.branches.alex),
  };
  ids.vans = [];
  for (const [i, rep] of cat.reps.entries()) {
    const van = await api.post<{ id: string }>('/warehouses', {
      name: `عربية ${rep.name}`,
      code: `VAN-${String(i + 1).padStart(2, '0')}`,
      branchId: ids.branches[rep.branch],
      kind: 'van',
      loadFromWarehouseId: ids.warehouses[rep.branch],
    });
    ids.vans.push(van.id);
  }

  const opening = '2026-09-28';
  const treasuries = await api.get<{ id: string; isDefault: boolean }[]>('/treasuries');
  const hqCash = treasuries.find((t) => t.isDefault)!.id;
  await api.patch(`/treasuries/${hqCash}`, { openingBalanceMinorUnits: '50000000', openingBalanceDate: opening });
  const treasury = (body: Record<string, unknown>) => api.post<{ id: string }>('/treasuries', { currency: CUR, openingBalanceDate: opening, ...body }).then((t) => t.id);
  ids.treasuries = {
    cash: {
      hq: hqCash,
      giza: await treasury({ code: 'CASH-GIZA', name: 'خزينة فرع الجيزة', kind: 'cash', branchId: ids.branches.giza, openingBalanceMinorUnits: '2000000' }),
      alex: await treasury({ code: 'CASH-ALEX', name: 'خزينة فرع الإسكندرية', kind: 'cash', branchId: ids.branches.alex, openingBalanceMinorUnits: '2000000' }),
    },
    bank: await treasury({ code: 'BANK-NBE', name: 'البنك الأهلي - جاري', kind: 'bank', bankName: 'البنك الأهلي المصري', accountNumber: '1203004500012', openingBalanceMinorUnits: '1500000000' }),
    bank2: await treasury({ code: 'BANK-CIB', name: 'البنك التجاري الدولي - جاري', kind: 'bank', bankName: 'CIB', accountNumber: '100023456789', openingBalanceMinorUnits: '600000000' }),
    repBoxes: [],
    driverCustody: [],
  };
  for (const [i, rep] of cat.reps.entries()) {
    ids.treasuries.repBoxes.push(await treasury({ code: `REPBOX-${String(i + 1).padStart(2, '0')}`, name: `خزنة المندوب ${rep.name}`, kind: 'cash', branchId: ids.branches[rep.branch] }));
  }

  const customers = await api.get<{ id: string; isSystemDefault: boolean }[]>('/customers');
  ids.walkIn = customers.find((c) => c.isSystemDefault)!.id;

  log('expense items');
  const categories = await api.get<{ id: string; kind: string; name: string; chartOfAccountId: string | null }[]>('/treasury-categories');
  const accounts = await api.get<{ id: string; code: string }[]>('/chart-of-accounts');
  const operating = accounts.find((a) => a.code === '52')!.id;
  const ensure = async (name: string, code: string) => {
    const found = categories.find((c) => c.kind === 'expense' && c.name === name && c.chartOfAccountId);
    if (found) return found.id;
    const account = accounts.find((a) => a.code === code)?.id ?? (await api.post<{ id: string }>('/chart-of-accounts', { code, name, accountType: 'expense', normalBalance: 'debit', parentId: operating })).id;
    const same = categories.find((c) => c.kind === 'expense' && c.name === name);
    if (same) {
      await api.patch(`/treasury-categories/${same.id}`, { chartOfAccountId: account });
      return same.id;
    }
    return (await api.post<{ id: string }>('/treasury-categories', { kind: 'expense', name, chartOfAccountId: account })).id;
  };
  ids.expense = {
    utilities: await ensure('كهرباء ومياه', '5281'),
    internet: await ensure('إنترنت واتصالات', '5282'),
    hospitality: await ensure('ضيافة ونظافة', '5283'),
    loading: await ensure('عمالة تحميل وتفريغ', '5284'),
    stationery: await ensure('أدوات مكتبية ومطبوعات', '5285'),
    tolls: await ensure('كارتة وانتظار', '5286'),
  };
  const rent = categories.find((c) => c.kind === 'expense' && c.name === 'إيجارات');
  if (rent) ids.expense.rent = rent.id;

  log(`items (${cat.products.length})`);
  const categoryIds = new Map<string, string>();
  for (const [key, name] of Object.entries(cat.categories)) categoryIds.set(key, (await api.post<{ id: string }>('/product-categories', { name })).id);
  const brandIds = new Map<string, string>();
  for (const brand of new Set(cat.products.map((p) => p.brand))) brandIds.set(brand, (await api.post<{ id: string }>('/product-brands', { name: brand })).id);
  ids.products = [];
  const wholesaleItems: { productId: string; priceAmountMinorUnits: string }[] = [];
  for (const [n, item] of cat.products.entries()) {
    const product = await api.post<{ id: string; variants?: { id: string }[] }>('/products', {
      code: item.code,
      name: item.name,
      unitOfMeasureId: ids.units.piece,
      trackingType: 'lot',
      itemType: 'stock',
      categoryId: categoryIds.get(item.category),
      brandId: brandIds.get(item.brand),
      salePrice: money(item.retail),
      purchasePrice: money(item.cost),
      defaultVariantBarcode: ean13(`622${String(2000000 + n * 7919).slice(-7)}${String(n % 100).padStart(2, '0')}`),
    });
    const variantId = product.variants?.[0]?.id ?? (await api.get<{ id: string }[]>(`/product-variants?productId=${product.id}`))[0]!.id;
    const cartonPieces = item.perBox * item.boxesPerCarton;
    const units = [];
    if (item.boxesPerCarton > 1) {
      units.push({ unitOfMeasureId: ids.units.box, factor: item.perBox, salePrice: money(item.wholesale * item.perBox), purchasePrice: money(item.cost * item.perBox), isDefaultSale: true });
    }
    units.push({
      unitOfMeasureId: ids.units.carton,
      factor: cartonPieces,
      salePrice: money(item.wholesale * 0.98 * cartonPieces),
      purchasePrice: money(item.cost * cartonPieces),
      isDefaultPurchase: true,
      isDefaultSale: item.boxesPerCarton === 1,
    });
    await api.put(`/products/${product.id}/units`, { units });
    ids.products.push({ productId: product.id, variantId });
    wholesaleItems.push({ productId: product.id, priceAmountMinorUnits: String(item.wholesale) });
    if ((n + 1) % 100 === 0) log(`  … ${n + 1} items`);
  }
  ids.wholesaleList = (await api.post<{ id: string }>('/price-lists', { name: 'أسعار الجملة', currency: CUR, items: wholesaleItems, notes: 'لعملاء الجملة والسلاسل' })).id;

  log('suppliers, stations, workshops, lessor');
  ids.suppliers = [];
  for (const s of cat.suppliers) {
    ids.suppliers.push((await api.post<{ id: string }>('/suppliers', { name: s.name, contactPerson: s.contact, phone: s.phone, defaultCurrency: CUR, paymentTermsDays: s.terms })).id);
  }
  const supplier = (name: string, terms = 30) => api.post<{ id: string }>('/suppliers', { name, defaultCurrency: CUR, paymentTermsDays: terms }).then((x) => x.id);
  ids.stations = [await supplier('محطة وطنية - طريق السويس'), await supplier('محطة موبيل - الهرم'), await supplier('محطة توتال - سموحة')];
  ids.workshops = [await supplier('مركز الأمانة لصيانة السيارات'), await supplier('ورشة الحاج سيد للنقل الثقيل')];
  ids.lessor = await supplier('شركة النصر لتأجير السيارات', 30);

  log('logins: accountants, reps, drivers');
  const permissions = await api.get<{ key: string }[]>('/permissions');
  const all = permissions.map((p) => p.key);
  const role = (name: string, keys: string[]) => api.post<{ id: string }>('/roles', { name, permissionKeys: keys }).then((r) => r.id);
  const accountantRole = await role('محاسب (محاكاة)', all.filter((k) => !k.startsWith('users.') && !k.startsWith('roles.') && k !== 'settings.manage'));
  const repRole = await role('مندوب عربية (محاكاة)', [
    'sales.view',
    'sales.create',
    'sales.invoices.post',
    'sales.payments.post',
    'sales.returns.create',
    'inventory.products.view',
    'inventory.van.use',
  ].filter((k) => all.includes(k)));
  const driverRole = await role('سواق (محاكاة)', ['fleet.trips.drive', 'fleet.fuel.record'].filter((k) => all.includes(k)));
  const user = async (email: string, fullName: string, roleId: string) =>
    (await api.post<{ id: string }>('/users', { email, password: SIM_PASSWORD, fullName, roleId })).id;
  const employeesOf = (r: string) => cat.employees.filter((e) => e.role === r);
  const userOfEmployee = new Map<number, string>();
  ids.accountants = [];
  for (const [i, e] of employeesOf('accountant').entries()) {
    const email = `acc${i + 1}@alomda-sim.local`;
    const userId = await user(email, e.name, accountantRole);
    userOfEmployee.set(e.index, userId);
    ids.accountants.push({ userId, email });
  }
  const driverUsers: { email: string; userId: string; index: number; branch: BranchKey; name: string }[] = [];
  for (const [i, e] of employeesOf('driver').entries()) {
    const email = `driver${i + 1}@alomda-sim.local`;
    const userId = await user(email, e.name, driverRole);
    userOfEmployee.set(e.index, userId);
    driverUsers.push({ email, userId, index: e.index, branch: e.branch, name: e.name });
  }
  const repUsers: { email: string; userId: string }[] = [];
  for (const [i, e] of employeesOf('rep').entries()) {
    const email = `rep${i + 1}@alomda-sim.local`;
    const userId = await user(email, e.name, repRole);
    userOfEmployee.set(e.index, userId);
    repUsers.push({ email, userId });
  }

  log(`employees (${cat.employees.length})`);
  const depts = new Map<string, string>();
  for (const d of new Set(cat.employees.map((e) => e.dept))) depts.set(d, (await api.post<{ id: string }>('/hr/departments', { name: d })).id);
  const jobs = new Map<string, string>();
  for (const j of new Set(cat.employees.map((e) => e.job))) jobs.set(j, (await api.post<{ id: string }>('/hr/job-titles', { name: j })).id);
  const transport = await api.post<{ id: string }>('/hr/salary-components', { name: 'بدل انتقال', kind: 'earning', calculation: 'fixed', defaultAmountMinorUnits: '50000' });
  ids.employees = [];
  for (const [i, e] of cat.employees.entries()) {
    const created = await api.post<{ id: string }>('/hr/employees', {
      fullName: e.name,
      gender: e.role === 'accountant' ? 'female' : 'male',
      phone: `0111${String(1000000 + i * 4111).slice(-7)}`,
      nationalId: `2${String(85010100000000 + i * 7777777).slice(0, 13)}`,
      branchId: ids.branches[e.branch],
      departmentId: depts.get(e.dept),
      jobTitleId: jobs.get(e.job),
      hireDate: '2024-01-01',
      employmentType: 'full_time',
      paymentMethod: i % 3 === 0 ? 'bank' : 'cash',
      bankName: i % 3 === 0 ? 'البنك الأهلي المصري' : null,
      bankAccount: i % 3 === 0 ? `12030045${String(1000 + i)}` : null,
      // Reps and drivers are on the road: no fingerprint days (migration 0140).
      attendanceTracked: e.role !== 'rep' && e.role !== 'driver',
      userId: userOfEmployee.get(i) ?? null,
    });
    await api.post(`/hr/employees/${created.id}/salaries`, { effectiveFrom: '2024-01-01', basicMinorUnits: String(e.basic * 100), lines: [{ componentId: transport.id }] });
    ids.employees.push(created.id);
  }

  // A custody needs its own asset account while Accounting is on (0138): «عهد الموظفين» under current assets.
  const current = accounts.find((a) => a.code === '11')!.id;
  const freeCode = ['118', '119', '1180'].find((c) => !accounts.some((a) => a.code === c))!;
  const custodyAccount = (await api.post<{ id: string }>('/chart-of-accounts', { code: freeCode, name: 'عهد الموظفين', accountType: 'asset', normalBalance: 'debit', parentId: current })).id;
  ids.drivers = [];
  for (const [i, d] of driverUsers.entries()) {
    const employeeId = ids.employees[d.index]!;
    ids.drivers.push({ employeeId, userId: d.userId, email: d.email });
    ids.treasuries.driverCustody.push(
      await treasury({ code: `CUST-DRV-${String(i + 1).padStart(2, '0')}`, name: `عهدة السواق ${d.name}`, kind: 'custody', employeeId, branchId: ids.branches[d.branch], chartOfAccountId: custodyAccount, allowTopUp: true }),
    );
  }

  log('reps');
  ids.commissionPlan = (await api.post<{ id: string }>('/commission-plans', {
    name: 'عمولة شرائح على التارجت',
    basis: 'collected',
    kind: 'tiered',
    tiers: [
      { fromPercent: 0, rate: 1 },
      { fromPercent: 80, rate: 1.5 },
      { fromPercent: 100, rate: 2 },
    ],
  })).id;
  ids.reps = [];
  for (const [i, r] of cat.reps.entries()) {
    const employee = employeesOf('rep')[i]!;
    const { email, userId } = repUsers[i]!;
    await api.put(`/users/${userId}/treasury-access`, { treasuries: [{ treasuryId: ids.treasuries.repBoxes[i]!, canDeposit: true, canWithdraw: false }], defaultTreasuryId: ids.treasuries.repBoxes[i]! });
    const rep = await api.post<{ id: string }>('/sales-reps', {
      code: r.code,
      name: r.name,
      phone: r.phone,
      userId,
      employeeId: ids.employees[employee.index]!,
      vanWarehouseId: ids.vans[i]!,
      commissionPlanId: ids.commissionPlan,
    });
    ids.reps.push({ id: rep.id, userId, email, employeeId: ids.employees[employee.index]! });
  }
  for (const month of ['2026-10', '2026-11']) {
    await api.put('/commission-targets', { month, targets: ids.reps.map((r, i) => ({ salesRepId: r.id, targetMinorUnits: String((i < 6 ? 180_000 : 140_000) * 100) })) });
  }

  log(`customers (${cat.customers.length})`);
  ids.customers = [];
  for (const [i, c] of cat.customers.entries()) {
    const created = await api.post<{ id: string }>('/customers', {
      name: c.name,
      customerType: 'business',
      phone: c.phone,
      address: c.area,
      defaultCurrency: CUR,
      paymentTermsDays: c.kind === 'wholesale' ? 30 : 7,
      creditLimitMinorUnits: c.kind === 'wholesale' ? '150000000' : '1500000',
      priceListId: c.kind === 'wholesale' ? ids.wholesaleList : null,
      salesRepId: c.repIndex === null ? null : ids.reps[c.repIndex]!.id,
    });
    ids.customers.push(created.id);
    if ((i + 1) % 300 === 0) log(`  … ${i + 1} customers`);
  }

  log('fleet: 12 vans + 3 trucks, drivers, renewals, rent contracts');
  ids.vehicles = [];
  for (let i = 0; i < 15; i++) {
    const van = i < 12;
    const branch: BranchKey = van ? cat.reps[i]!.branch : 'hq';
    const rented = [3, 7, 12, 14].includes(i);
    const driver = ids.drivers[i]!;
    const vehicle = await api.post<{ id: string }>('/vehicles', {
      plateNumber: `${['ق ر ص', 'ن ط ع', 'م ل ك', 'س ب ي', 'ج د هـ'][i % 5]} ${1000 + i * 137}`,
      vehicleType: van ? 'van' : 'truck',
      make: van ? 'سوزوكي' : 'ميتسوبيشي',
      model: van ? 'كاري' : 'كانتر',
      modelYear: 2019 + (i % 6),
      fuelType: van ? 'petrol' : 'diesel',
      tankCapacityLiters: van ? 45 : 100,
      branchId: ids.branches[branch],
      ownership: rented ? 'rented' : 'owned',
      warehouseId: van ? ids.vans[i]! : null,
      acquisitionDate: '2024-01-01',
      odometer: 40_000 + i * 9_000,
      driverEmployeeId: driver.employeeId,
    });
    ids.vehicles.push({ id: vehicle.id, warehouseId: van ? ids.vans[i]! : null, driverIndex: i, rented, branch });
    await api.post('/vehicle-documents', { vehicleId: vehicle.id, kind: 'traffic_licence', title: 'رخصة تسيير', expiryDate: i === 5 ? '2026-10-20' : '2027-06-30', remindDays: 30 });
    await api.post('/vehicle-documents', { vehicleId: vehicle.id, kind: 'insurance', title: 'تأمين شامل', expiryDate: i === 9 ? '2026-11-10' : '2027-03-31', remindDays: 30 });
    if (rented) {
      await api.post('/vehicle-rent-contracts', {
        vehicleId: vehicle.id,
        supplierId: ids.lessor,
        startDate: '2026-09-05',
        monthlyAmountMinorUnits: String((van ? 14_000 : 28_000) * 100),
        lessorReference: `عقد ${i + 1}/2026`,
        autoPost: i === 14,
      });
    }
  }

  void schema;
  return ids;
}

function ean13(twelve: string): string {
  const digits = twelve.slice(0, 12).split('').map(Number);
  const sum = digits.reduce((s, d, i) => s + d * (i % 2 ? 3 : 1), 0);
  return `${digits.join('')}${(10 - (sum % 10)) % 10}`;
}
