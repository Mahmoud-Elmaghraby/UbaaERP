/**
 * Arabic message catalog for every domain-error `code` thrown across the
 * API (CLAUDE.md refactor, 2026-09: errors were previously English-only,
 * unexplained "raw" text with no code a client could branch on).
 * DomainExceptionFilter looks a thrown error's `code` up here and returns
 * the Arabic text to the client; the error's own `message` (English) stays
 * internal, for logs and tests only.
 *
 * Keep this file DATA, not logic — a translator or reviewer should be able
 * to scan it without reading TypeScript. `{placeholder}` tokens are
 * replaced by formatArMessage() from the error's `params`. A code missing
 * here falls back to a generic message instead of throwing — a missing
 * translation must never itself crash the request.
 *
 * NOT_FOUND messages deliberately do NOT interpolate the id: showing a
 * raw UUID to an end user is not useful in any language. DUPLICATE
 * messages DO interpolate the offending value (a code/name/sku/email is
 * human-meaningful and helps the user fix the conflict).
 */
export const AR_MESSAGES: Record<string, string> = {
  // ---- entity "not found" (see entity-errors.ts: entityNotFound) ----
  'BRANCH.NOT_FOUND': 'لم يتم العثور على الفرع المطلوب.',
  'WAREHOUSE.NOT_FOUND': 'لم يتم العثور على المستودع المطلوب.',
  'WAREHOUSE_LOCATION.DEFAULT_LOCKED': 'الموقع الافتراضي للمخزن مينفعش يتغير كوده أو يتوقف أو يتمسح، لأن البيع والاستلام والمرتجعات بيمشوا عليه. تقدر تغيّر اسمه بس.',
  'WAREHOUSE_LOCATION.NOT_FOUND': 'لم يتم العثور على موقع التخزين المطلوب داخل المستودع.',
  'PRODUCT.NOT_FOUND': 'لم يتم العثور على المنتج المطلوب.',
  'PRODUCT_VARIANT.NOT_FOUND': 'لم يتم العثور على نوع المنتج (variant) المطلوب.',
  'UNIT_OF_MEASURE.NOT_FOUND': 'لم يتم العثور على وحدة القياس المطلوبة.',
  'STOCK_LEVEL.NOT_FOUND': 'لم يتم العثور على مستوى مخزون مطابق.',
  'STOCK_MOVEMENT.NOT_FOUND': 'لم يتم العثور على حركة المخزون المطلوبة.',
  'LANDED_COST.NOT_FOUND': 'لم يتم العثور على التكلفة الإضافية (Landed Cost) المطلوبة.',
  'STOCK_COUNT.NOT_FOUND': 'لم يتم العثور على مستند الجرد / رصيد أول المدة المطلوب.',
  'STOCK_COUNT_LINE.NOT_FOUND': 'لم يتم العثور على سطر الجرد المطلوب.',
  'STOCK_TRANSFER.NOT_FOUND': 'لم يتم العثور على التحويل المخزني المطلوب.',
  'STOCK_TRANSFER_LINE.NOT_FOUND': 'لم يتم العثور على سطر التحويل المطلوب.',
  'STOCK_ADJUSTMENT.NOT_FOUND': 'لم يتم العثور على تسوية المخزون المطلوبة.',
  'STOCK_ADJUSTMENT_REASON.NOT_FOUND': 'لم يتم العثور على سبب التسوية المطلوب.',
  'PRODUCT_IMAGE.NOT_FOUND': 'لم يتم العثور على صورة الصنف المطلوبة.',
  'FISCAL_YEAR.NOT_FOUND': 'لم يتم العثور على السنة المالية المطلوبة.',
  'CHART_OF_ACCOUNT.NOT_FOUND': 'لم يتم العثور على الحساب المحاسبي المطلوب.',
  'BANK_ACCOUNT.NOT_FOUND': 'لم يتم العثور على الحساب البنكي المطلوب.',
  'JOURNAL_ENTRY.NOT_FOUND': 'لم يتم العثور على القيد المحاسبي المطلوب.',
  'JOURNAL_ENTRY_LINE.NOT_FOUND': 'لم يتم العثور على سطر القيد المحاسبي المطلوب.',
  'COST_CENTER.NOT_FOUND': 'لم يتم العثور على مركز التكلفة المطلوب.',
  'ACCOUNTING_PERIOD.FISCAL_YEAR_CLOSED': 'الفترة "{name}" تابعة للسنة المالية المقفولة "{fiscalYear}". افتح السنة الأول.',
  'BRANCH.ACCESS_DENIED': 'ده تابع لفرع مش من فروعك، فمش متاح لك.',
  'BRANCH.MAIN_PROTECTED': 'الفرع الرئيسي مينفعش يتمسح أو يتقفل، لأن كل حاجة مش متسجلة على فرع تاني بتتسجل عليه.',
  'DOCUMENT_DATE.IN_FUTURE': 'تاريخ المستند ({date}) في المستقبل، والإعدادات مش سامحة بمستندات بتاريخ مستقبلي.',
  'DOCUMENT_DATE.PERIOD_CLOSED': 'الفترة المحاسبية "{name}" مقفولة، مينفعش تسجّل مستند بتاريخ {date}. افتح الفترة الأول أو غيّر تاريخ المستند.',
  'ACCOUNTING_PERIOD.NOT_FOUND': 'لم يتم العثور على الفترة المحاسبية المطلوبة.',
  'PURCHASE_REQUISITION.NOT_FOUND': 'لم يتم العثور على طلب الشراء المطلوب.',
  'PURCHASE_ORDER.NOT_FOUND': 'لم يتم العثور على أمر الشراء المطلوب.',
  'PURCHASE_INVOICE.NOT_FOUND': 'لم يتم العثور على فاتورة الشراء المطلوبة.',
  'SUPPLIER_QUOTATION.NOT_FOUND': 'لم يتم العثور على عرض سعر المورد المطلوب.',
  'RFQ.NOT_FOUND': 'لم يتم العثور على طلب عرض السعر (RFQ) المطلوب.',
  'SUPPLIER.NOT_FOUND': 'لم يتم العثور على المورد المطلوب.',
  'GOODS_RECEIPT.NOT_FOUND': 'لم يتم العثور على إذن استلام البضاعة المطلوب.',
  'PURCHASE_RETURN.NOT_FOUND': 'لم يتم العثور على مرتجع الشراء المطلوب.',
  'PURCHASE_DEBIT_NOTE.NOT_FOUND': 'لم يتم العثور على إشعار الخصم المطلوب.',
  'SALES_ORDER.NOT_FOUND': 'لم يتم العثور على أمر البيع المطلوب.',
  'SALES_INVOICE.NOT_FOUND': 'لم يتم العثور على فاتورة البيع المطلوبة.',
  'SALES_RETURN.NOT_FOUND': 'لم يتم العثور على مرتجع البيع المطلوب.',
  'SALES_CREDIT_NOTE.NOT_FOUND': 'لم يتم العثور على إشعار الدائن المطلوب.',
  'QUOTATION.NOT_FOUND': 'لم يتم العثور على عرض السعر المطلوب.',
  'CUSTOMER.NOT_FOUND': 'لم يتم العثور على العميل المطلوب.',
  'DELIVERY.NOT_FOUND': 'لم يتم العثور على إذن التسليم المطلوب.',
  'PAYMENT.NOT_FOUND': 'لم يتم العثور على الدفعة المطلوبة.',
  'SUPPLIER_PAYMENT.NOT_FOUND': 'لم يتم العثور على مدفوعات المورد المطلوبة.',
  'POS_SESSION.NOT_FOUND': 'لم يتم العثور على جلسة نقطة البيع المطلوبة.',
  'CUSTOM_FIELD_DEFINITION.NOT_FOUND': 'لم يتم العثور على الحقل المخصص المطلوب.',
  'NUMBERING_SEQUENCE.NOT_FOUND': 'لم يتم العثور على تسلسل الترقيم المطلوب.',
  'DOCUMENT_TEMPLATE.NOT_FOUND': 'لم يتم العثور على قالب المستند المطلوب.',
  'TAX_RULE.NOT_FOUND': 'لم يتم العثور على القاعدة الضريبية المطلوبة.',
  'USER.NOT_FOUND': 'لم يتم العثور على المستخدم المطلوب.',
  'RECURRING_ENTRY.NOT_FOUND': 'لم يتم العثور على القيد المتكرر المطلوب.',
  'FIXED_ASSET.NOT_FOUND': 'لم يتم العثور على الأصل الثابت المطلوب.',
  'BUDGET.NOT_FOUND': 'لم يتم العثور على الموازنة المطلوبة.',
  'BANK_STATEMENT_LINE.NOT_FOUND': 'لم يتم العثور على سطر كشف البنك المطلوب.',
  'ROLE.NOT_FOUND': 'لم يتم العثور على الدور (Role) المطلوب.',

  // ---- Settings module ----
  'BRANCH.DUPLICATE_CODE': 'يوجد فرع آخر بنفس الرمز "{value}" بالفعل.',
  'CUSTOM_FIELD_DEFINITION.DUPLICATE_FIELD_KEY':
    'يوجد حقل مخصص بنفس المعرّف "{fieldKey}" على نوع العنصر "{entityType}" بالفعل.',
  'DOCUMENT_TEMPLATE.DUPLICATE_DEFAULT_ON_CREATE':
    'يوجد بالفعل قالب افتراضي لنوع المستند "{documentType}" — يجب إلغاء تعيين القالب الافتراضي الحالي أولاً قبل تعيين قالب آخر.',
  'DOCUMENT_TEMPLATE.DUPLICATE_DEFAULT_ON_UPDATE':
    'يوجد بالفعل قالب آخر مُعيَّن كافتراضي لهذا النوع من المستندات.',
  'NUMBERING_SEQUENCE.NOT_CONFIGURED': 'لا يوجد تسلسل ترقيم لنوع المستند "{documentType}" — أضفه من الإعدادات › الترقيم.',
  'NUMBERING_SEQUENCE.DUPLICATE': 'يوجد بالفعل تسلسل ترقيم لنوع المستند "{documentType}".',
  'FEATURE_TOGGLES.UNKNOWN_FEATURE_KEY': 'مفتاح الميزة "{featureKey}" غير معروف.',
  'FEATURE_TOGGLES.NOT_GRANTED_BY_PLAN':
    'لا يمكن تفعيل ميزة "{featureKey}" — باقة الاشتراك الحالية لا تشمل هذه الميزة.',

  // ---- Inventory module ----
  'PRODUCT.DUPLICATE_CODE_OR_VARIANT_SKU':
    'يوجد منتج آخر بنفس الرمز "{code}" (أو رمز الوحدة الافتراضي) بالفعل.',
  'PRODUCT.DUPLICATE_CODE': 'يوجد منتج آخر بنفس الرمز "{value}" بالفعل.',
  'PRODUCT_VARIANT.DUPLICATE_BARCODE': 'الباركود "{value}" مستخدم بالفعل لصنف آخر.',
  'PRODUCT_VARIANT.DUPLICATE_SKU': 'يوجد نوع منتج آخر بنفس رمز الصنف (SKU) "{value}" بالفعل.',
  'WAREHOUSE.DUPLICATE_CODE': 'يوجد مستودع آخر بنفس الرمز "{value}" بالفعل.',
  'WAREHOUSE_LOCATION.DUPLICATE_CODE_IN_WAREHOUSE':
    'يوجد موقع تخزين آخر بنفس الرمز "{code}" داخل هذا المستودع بالفعل.',
  'SALES_CHANNEL.NOT_FOUND': 'قناة البيع المطلوبة مش موجودة.',
  'SALES_CHANNEL.DUPLICATE_CODE': 'فيه قناة بيع تانية بنفس الكود "{value}".',
  'SALES_CHANNEL.MARKETPLACE_INCOMPLETE': 'قناة المنصة لازم يتحدد لها العميل اللي بيمثلها والخزينة اللي فلوسها بتتجمع فيها.',
  'PRICE_LIST.NOT_FOUND': 'قائمة الأسعار المطلوبة مش موجودة.',
  'PRICE_LIST.DUPLICATE_NAME': 'فيه قائمة أسعار تانية بنفس الاسم "{value}".',
  'PRICE_LIST.IN_USE': 'القائمة دي متحددة لعملاء أو موردين، فمينفعش تتمسح. وقّفها بدل ما تمسحها.',
  'SUPPLIER.PRICE_LIST_KIND': 'المورد ينفع يتحدد له قائمة أسعار موردين بس.',
  'PRICE_LIST.DUPLICATE_ITEM': 'نفس الصنف بنفس الحد الأدنى للكمية متكرر في القائمة.',
  'PRICE_LIST.VARIANT_MISMATCH': 'فيه سطر في القائمة مقاسه/لونه مش تابع للمنتج المختار.',
  'EMPLOYEE.NOT_FOUND': 'الموظف المطلوب مش موجود.',
  'EMPLOYEE.DUPLICATE_CODE': 'فيه موظف تاني بنفس الكود "{value}".',
  'EMPLOYEE.DUPLICATE_NATIONAL_ID': 'فيه موظف تاني بنفس الرقم القومي "{value}".',
  'EMPLOYEE.DUPLICATE_USER': 'المستخدم ده مربوط بموظف تاني بالفعل.',
  'EMPLOYEE.MANAGER_CYCLE': 'مينفعش "{name}" يبقى مدير للموظف ده، لأنه تابع له في الهيكل.',
  'EMPLOYEE.MANAGER_NOT_ACTIVE': 'المدير "{name}" مش موظف نشط.',
  'EMPLOYEE.LINK_NOT_FOUND': 'الفرع أو الإدارة أو المسمى أو المستخدم اللي اخترته مش موجود.',
  'EMPLOYEE.TERMINATION_BEFORE_HIRE': 'تاريخ انتهاء الخدمة لازم يكون بعد تاريخ التعيين.',
  'EMPLOYEE.STATUS_UNCHANGED': 'الموظف حالته بالفعل كده.',
  'EMPLOYEE.TERMINATED_READ_ONLY': 'الموظف ده انتهت خدمته — رجّعه نشط الأول لو محتاج تعدّل ملفه.',
  'EMPLOYEE.IN_USE': 'الموظف ده مرتبط بسجلات تانية، فمينفعش يتمسح. أنهِ خدمته بدل ما تمسحه.',
  'HR_DEPARTMENT.NOT_FOUND': 'الإدارة المطلوبة مش موجودة.',
  'HR_DEPARTMENT.DUPLICATE_NAME': 'فيه إدارة تانية بنفس الاسم "{value}".',
  'HR_DEPARTMENT.PARENT_CYCLE': 'مينفعش الإدارة تبقى تابعة لنفسها أو لإدارة تحتها.',
  'HR_DEPARTMENT.IN_USE': 'الإدارة "{name}" فيها موظفين أو إدارات فرعية، فمينفعش تتمسح. وقّفها بدل ما تمسحها.',
  'HR_JOB_TITLE.NOT_FOUND': 'المسمى الوظيفي المطلوب مش موجود.',
  'HR_JOB_TITLE.DUPLICATE_NAME': 'فيه مسمى وظيفي تاني بنفس الاسم "{value}".',
  'HR_JOB_TITLE.IN_USE': 'المسمى "{name}" مستخدم لموظفين، فمينفعش يتمسح. وقّفه بدل ما تمسحه.',
  'HR_SALARY_COMPONENT.NOT_FOUND': 'البند المطلوب مش موجود.',
  'HR_SALARY_COMPONENT.DUPLICATE_NAME': 'فيه بند تاني بنفس الاسم "{value}".',
  'HR_SALARY_COMPONENT.IN_USE': 'البند "{name}" موجود على مرتبات موظفين، فمينفعش يتمسح. وقّفه بدل ما تمسحه.',
  'HR_SALARY_COMPONENT.INACTIVE': 'البند "{name}" موقوف، فمينفعش يتضاف على مرتب.',
  'HR_SALARY_COMPONENT.TYPE_LOCKED': 'البند "{name}" موجود على مرتبات، فمينفعش تغيّر نوعه أو طريقة حسابه. اعمل بند جديد.',
  'HR_EMPLOYEE_SALARY.NOT_FOUND': 'تعديل المرتب المطلوب مش موجود.',
  'HR_SALARY.DUPLICATE_DATE': 'الموظف عنده تعديل مرتب بنفس التاريخ {date}.',
  'HR_SALARY.BEFORE_HIRE': 'المرتب مينفعش يبدأ قبل تاريخ التعيين ({date}).',
  'EMPLOYEE.DUPLICATE_ATTENDANCE_CODE': 'فيه موظف تاني بنفس رقم البصمة "{value}".',
  'HR_SHIFT.NOT_FOUND': 'الوردية المطلوبة مش موجودة.',
  'HR_SHIFT.DUPLICATE_NAME': 'فيه وردية تانية بنفس الاسم "{value}".',
  'HR_SHIFT.IN_USE': 'الوردية "{name}" عليها موظفين، فمينفعش تتمسح. وقّفها بدل ما تمسحها.',
  'HR_SHIFT.DEFAULT_REQUIRED': 'لازم يفضل فيه وردية أساسية نشطة. اختار وردية تانية أساسية الأول.',
  'HR_SHIFT.ZERO_LENGTH': 'بداية الوردية ونهايتها لازم يكونوا مختلفين.',
  'HR_HOLIDAY.NOT_FOUND': 'الإجازة المطلوبة مش موجودة.',
  'HR_ATTENDANCE_DAY.NOT_FOUND': 'اليوم المطلوب مش موجود في كشف الحضور.',
  'HR_ATTENDANCE.RANGE': 'اختار فترة سنة أو أقل.',
  'HR_LEAVE_TYPE.NOT_FOUND': 'نوع الإجازة المطلوب مش موجود.',
  'HR_LEAVE_TYPE.DUPLICATE_NAME': 'فيه نوع إجازة تاني بنفس الاسم "{value}".',
  'HR_LEAVE_TYPE.IN_USE': 'نوع الإجازة ده عليه طلبات، فمينفعش يتمسح. وقّفه بدل ما تمسحه.',
  'HR_LEAVE_TYPE.INACTIVE': 'نوع الإجازة "{name}" موقوف.',
  'HR_LEAVE_TYPE.BAD_PARENT': 'النوع ممكن يتخصم من رصيد نوع رئيسي واحد بس، والاتنين لازم يكون ليهم رصيد.',
  'HR_LEAVE_TYPE.NO_BALANCE': 'نوع الإجازة ده ملوش رصيد.',
  'HR_LEAVE_REQUEST.NOT_FOUND': 'طلب الإجازة المطلوب مش موجود.',
  'HR_LEAVE.INSUFFICIENT_BALANCE': 'رصيد "{type}" مش كفاية: فاضل {available} يوم والطلب {days} يوم.',
  'HR_LEAVE.OVERLAP': 'الفترة دي متداخلة مع طلب الإجازة {number}.',
  'HR_LEAVE.CROSS_YEAR': 'الإجازة مينفعش تعدّي لسنة تانية — قسّمها طلبين.',
  'HR_LEAVE.NO_WORKING_DAYS': 'الفترة دي كلها إجازات أسبوعية أو رسمية، مفيش أيام شغل تتخصم.',
  'HR_LEAVE.BEFORE_HIRE': 'الإجازة بتبدأ قبل تاريخ التعيين.',
  'HR_LEAVE.NOT_PENDING': 'الطلب ده اتاخد فيه قرار قبل كده.',
  'HR_LEAVE.NOT_OPEN': 'ينفع تلغي طلب معلّق أو موافَق عليه بس.',
  'HR_LEAVE.SELF_APPROVAL': 'مينفعش توافق أو ترفض إجازتك انت.',
  'HR_LOAN.NOT_A_CUSTODY': '"{name}" مش عهدة موظف.',
  'HR_LOAN.CUSTODY_BALANCE': 'عهدة "{name}" فيها {balance} {currency} بس — المبلغ لازم يكون أكبر من صفر وما يزيدش عن الرصيد.',
  'HR_LOAN.NOT_FOUND': 'السلفة المطلوبة مش موجودة.',
  'HR_LOAN.BAD_SCHEDULE': 'السلفة لازم تتقسط على من 1 لـ 120 قسط شهري.',
  'HR_LOAN.OVERPAYMENT': 'المبلغ أكبر من الباقي على السلفة.',
  'HR_LOAN.WRONG_STATUS': 'حالة السلفة متسمحش بالعملية دي.',
  'HR_LOAN.SELF_APPROVAL': 'مينفعش توافق أو ترفض سلفتك انت.',
  'HR_LOAN.TREASURY_CURRENCY': 'الخزينة "{name}" بعملة مختلفة؛ السلف بعملة الشركة ({currency}).',
  'HR_LOAN.REPAY_BEFORE_DISBURSE': 'السداد مينفعش يكون قبل تاريخ صرف السلفة.',
  'HR_LOAN.NOTHING_TO_POSTPONE': 'مفيش أقساط مستحقة من الشهر ده ورايح.',
  'HR_PAY_ADJUSTMENT.NOT_FOUND': 'البند المطلوب مش موجود.',
  'HR_PAY_ADJUSTMENT.SETTLED': 'البند ده دخل في مسير رواتب، فمينفعش يتمسح.',
  'HR_PAYROLL_RUN.NOT_FOUND': 'مسير الرواتب المطلوب مش موجود.',
  'HR_PAYROLL_LINE.NOT_FOUND': 'سطر الموظف المطلوب مش موجود في المسير.',
  'HR_PAYROLL.NO_EMPLOYEES': 'مفيش موظفين يتعملهم مسير للشهر ده (أو كلهم في مسير تاني).',
  'HR_PAYROLL.WRONG_STATUS': 'حالة المسير متسمحش بالعملية دي.',
  'HR_PAYROLL.NOTHING_TO_PAY': 'مفيش مرتبات باقية تتصرف في المسير ده.',
  'HR_PAYROLL.PAY_BEFORE_MONTH': 'المرتب مينفعش يتصرف قبل أول الشهر بتاعه.',
  'HR_SALARY.LOCKED_BY_PAYROLL': 'المسير {number} صرف شهر {month}، فالمرتبات اللي قبلها مقفولة.',
  'SALES_REP.NOT_FOUND': 'المندوب المطلوب مش موجود.',
  'SALES_REP.DUPLICATE_CODE': 'فيه مندوب تاني بنفس الكود "{value}".',
  'SALES_REP.IN_USE': 'المندوب ده عليه عملاء أو مستندات، فمينفعش يتمسح. وقّفه بدل ما تمسحه.',
  'SALES_REP.INACTIVE': 'المندوب "{name}" موقوف، اختار مندوب تاني.',
  'SALES_REP.USER_NOT_FOUND': 'المستخدم اللي اخترته للمندوب مش موجود.',
  'SALES_REP.EMPLOYEE_TAKEN': 'الموظف ده مربوط بمندوب تاني بالفعل.',
  'SALES_REP.EMPLOYEE_NOT_FOUND': 'الموظف اللي اخترته للمندوب مش موجود.',
  'CHANNEL_SETTLEMENT.NOT_FOUND': 'التسوية المطلوبة مش موجودة.',
  'CHANNEL_SETTLEMENT.DUPLICATE_STATEMENT': 'الكشف "{reference}" متسجل قبل كده في التسوية {number}.',
  'CHANNEL_SETTLEMENT.FEE_ACCOUNT_MISSING': 'بند المصروف "{name}" ملوش حساب في دليل الحسابات — حدده من بنود الخزينة قبل الترحيل.',
  'CHANNEL_SETTLEMENT.NOT_DRAFT': 'التسوية دي اترحّلت خلاص، ومينفعش تتعدل أو تتمسح.',
  'CHANNEL_SETTLEMENT.FEE_CATEGORY_REQUIRED': 'كل سطر خصم (عمولة/شحن/إعلانات) محتاج يتحدد له بند المصروف.',
  'CHANNEL_SETTLEMENT.REFUNDS_EXCEED_ORDERS': 'المرتجعات المخصومة في الكشف أكبر من الأوردرات المدفوعة — راجع الكشف.',
  'CHANNEL_SETTLEMENT.CHANNEL_NOT_MARKETPLACE': 'القناة "{name}" مش منصة مربوطة بعميل وخزينة.',
  'CURRENCY.NOT_FOUND': 'العملة المطلوبة مش موجودة.',
  'CURRENCY.DUPLICATE_CODE': 'العملة "{value}" موجودة بالفعل.',
  'CURRENCY.COMPANY_CURRENCY': 'مينفعش توقف عملة الشركة الأساسية.',
  'CURRENCY.NOT_USABLE': 'العملة "{code}" مش موجودة أو موقوفة — فعّلها من الإعدادات › العملات.',
  'NUMBERING.NO_FREE_CODE': 'مفيش كود متاح للترقيم التلقائي — عدّل البادئة أو الرقم التالي من الإعدادات › ترقيم المستندات.',
  'PRODUCT.UNIT_REQUIRED': 'اختر وحدة القياس (مفيش وحدة افتراضية محددة في إعدادات المخزون).',
  'PRODUCT.CODE_REQUIRED': 'كود الصنف مطلوب (التوليد التلقائي للأكواد غير مفعّل من إعدادات المخزون).',
  'PRODUCT.CODE_GENERATION_FAILED': 'تعذّر توليد كود صنف جديد — راجع تسلسل ترقيم الأصناف في الإعدادات.',
  'PRODUCT_VARIANT.SKU_GENERATION_FAILED': 'تعذّر توليد رمز SKU للصنف.',
  'PRODUCT_VARIANT.BARCODE_GENERATION_FAILED': 'تعذّر توليد باركود جديد — جرّب بادئة باركود مختلفة من إعدادات المخزون.',
  'INVENTORY_SETTINGS.INVALID_BARCODE_PREFIX': 'بادئة الباركود يجب أن تكون من 1 إلى 7 أرقام.',
  'PRODUCT_CATEGORY.NOT_FOUND': 'لم يتم العثور على التصنيف المطلوب.',
  'PRODUCT_CATEGORY.DUPLICATE_NAME': 'يوجد تصنيف بنفس الاسم "{value}" في نفس المستوى بالفعل.',
  'PRODUCT_CATEGORY.IN_USE': 'لا يمكن حذف التصنيف لوجود أصناف أو تصنيفات فرعية تحته — يمكنك إيقافه بدلًا من حذفه.',
  'PRODUCT_CATEGORY.CYCLE': 'لا يمكن نقل التصنيف تحت نفسه أو تحت أحد تصنيفاته الفرعية.',
  'PRODUCT_BRAND.NOT_FOUND': 'لم يتم العثور على الماركة المطلوبة.',
  'PRODUCT_BRAND.DUPLICATE_NAME': 'توجد ماركة بنفس الاسم "{value}" بالفعل.',
  'PRODUCT_BRAND.IN_USE': 'لا يمكن حذف الماركة لأنها مستخدمة في أصناف — يمكنك إيقافها بدلًا من حذفها.',
  'STOCK_MOVEMENT.SERVICE_ITEM': '"{name}" صنف خدمي وليس له رصيد مخزون.',
  'PRODUCT_VARIANT.MATRIX_INVALID_OPTIONS': 'اختار قيم لخصائص الصنف نفسه (مثل المقاس واللون) قبل توليد المتغيرات.',
  'PRODUCT_VARIANT.MATRIX_TOO_LARGE': 'عدد التركيبات ({requested}) أكبر من المسموح في المرة الواحدة ({max}).',
  'INVENTORY_SETTINGS.INVALID_SCALE_LAYOUT': 'بادئة باركود الميزان + طول كود الصنف لازم يسيبوا 3 أرقام على الأقل للوزن أو السعر.',
  'PRODUCT.IN_USE': 'لا يمكن حذف المنتج لوجود حركات مخزون أو مستندات مرتبطة به — يمكنك إيقافه بدلًا من حذفه.',
  'PRODUCT.UNIT_LOCKED_BY_STOCK': 'لا يمكن تغيير وحدة القياس لمنتج له حركات مخزون مسجلة.',
  'PRODUCT.TRACKING_LOCKED_BY_STOCK': 'لا يمكن تغيير نوع التتبع (دفعات/أرقام تسلسلية) لمنتج له حركات مخزون مسجلة.',
  'UNIT_OF_MEASURE.IN_USE': 'لا يمكن حذف وحدة القياس لأنها مستخدمة في منتجات أو وحدات أخرى.',
  'WAREHOUSE.IN_USE': 'لا يمكن حذف المستودع لوجود مخزون أو مستندات مرتبطة به.',
  'WAREHOUSE_LOCATION.HAS_STOCK': 'لا يمكن حذف موقع تخزين يحتوي على مخزون مسجل.',
  'UNIT_OF_MEASURE.DUPLICATE_NAME': 'توجد وحدة قياس أخرى بنفس الاسم "{name}" بالفعل.',
  'UNIT_OF_MEASURE.CANNOT_BE_OWN_BASE_UNIT': 'لا يمكن أن تكون وحدة القياس هي الوحدة الأساسية لنفسها.',
  'UNIT_OF_MEASURE.BASE_UNIT_ITSELF_DERIVED':
    'الوحدة "{name}" مشتقة من وحدة أخرى، ولا يمكن استخدامها كوحدة أساسية (سلاسل التحويل المتعددة غير مدعومة).',
  'UNIT_OF_MEASURE.CONVERSION_FAILED': 'تعذّر تحويل الكمية بين وحدتي القياس: {reason}',
  'LANDED_COST.TOTAL_MUST_BE_POSITIVE': 'يجب أن يكون إجمالي التكلفة الإضافية (Landed Cost) مبلغًا موجبًا.',
  'LANDED_COST.AT_LEAST_ONE_MOVEMENT_REQUIRED':
    'يجب اختيار حركة مخزون واحدة على الأقل لتوزيع التكلفة الإضافية عليها.',
  'LANDED_COST.DUPLICATE_MOVEMENT_IDS':
    'لا يمكن تكرار نفس حركة المخزون أكثر من مرة في عملية توزيع واحدة للتكلفة الإضافية.',
  'LANDED_COST.NO_STOCK_ON_HAND':
    'لا يمكن تطبيق التكلفة الإضافية على هذه الحركة: لا يوجد مخزون متاح حاليًا في هذا الموقع (تم استهلاكه بالكامل).',
  'LANDED_COST.MOVEMENT_NOT_INCOMING':
    'لا يمكن تطبيق التكلفة الإضافية إلا على حركات مخزون "وارد"؛ الحركة المحددة من نوع "{movementType}".',
  'LANDED_COST.MOVEMENT_MISSING_UNIT_COST':
    'حركة المخزون المحددة لا تحتوي على تكلفة وحدة مسجلة لاستخدامها في توزيع التكلفة الإضافية.',
  'LANDED_COST.ZERO_TOTAL_WEIGHT': 'لا يمكن توزيع التكلفة الإضافية على حركات مجموع كمياتها/قيمتها يساوي صفرًا.',
  'LANDED_COST.TOTAL_TOO_SMALL_TO_SPLIT':
    'إجمالي التكلفة الإضافية صغير جدًا بحيث لا يمكن توزيعه على جميع الحركات المحددة — يجب أن يحصل كل سطر على مبلغ موجب.',
  'STOCK_MOVEMENT.QUANTITY_MUST_BE_POSITIVE': 'يجب أن تكون كمية حركة المخزون رقمًا موجبًا.',
  'STOCK_MOVEMENT.INCOMING_REQUIRES_UNIT_COST': 'حركة المخزون الواردة تتطلب تحديد تكلفة الوحدة.',
  'STOCK_MOVEMENT.UNSUPPORTED_TYPE': 'نوع حركة المخزون "{type}" غير مدعوم.',
  'STOCK_MOVEMENT.TRANSFER_QUANTITY_MUST_BE_POSITIVE': 'يجب أن تكون كمية تحويل المخزون رقمًا موجبًا.',
  'STOCK_MOVEMENT.TRANSFER_SAME_LOCATION': 'لا يمكن تحويل المخزون إلى نفس الموقع.',
  'STOCK_MOVEMENT.TRANSFER_REQUIRES_LOT_ID':
    'تحويل منتج يخضع لتتبع الدُفعات/الأرقام التسلسلية يتطلب تحديد الدُفعة (lotId) المراد تحويلها.',
  'STOCK_MOVEMENT.UNIT_COST_REQUIRED_NO_EXISTING_STOCK':
    'تحديد تكلفة الوحدة مطلوب: لا يوجد مخزون سابق لهذا الصنف في هذا الموقع للاعتماد عليه.',
  'STOCK_MOVEMENT.CURRENCY_MISMATCH':
    'تعارض في العملة: المخزون الحالي مُقيَّم بعملة "{existing}"، بينما الحركة تستخدم عملة "{used}". التقييم متعدد العملات غير مدعوم.',
  'STOCK_MOVEMENT.SERIAL_RECEIVE_QTY_MUST_BE_ONE':
    'المنتجات ذات التتبع بالرقم التسلسلي يجب استلامها بكمية واحدة فقط (=1) لكل رقم تسلسلي.',
  'STOCK_MOVEMENT.TRACKING_LABEL_REQUIRED': 'هذا المنتج يخضع للتتبع، ويجب إدخال {trackingLabel}.',
  'STOCK_MOVEMENT.UNIT_COST_NEGATIVE': 'لا يمكن أن تكون تكلفة الوحدة في حركة المخزون بالسالب.',
  'STOCK_MOVEMENT.SERIAL_ALREADY_IN_STOCK': 'الرقم التسلسلي "{serialNumber}" موجود بالفعل في المخزون.',
  'STOCK_MOVEMENT.INSUFFICIENT_STOCK':
    'المخزون غير كافٍ: الكمية المطلوبة {requested}، والمتاح في هذا الموقع {available} فقط.',
  'STOCK_MOVEMENT.SERIAL_ISSUE_QTY_MUST_BE_ONE':
    'المنتجات ذات التتبع بالرقم التسلسلي يجب صرفها بكمية واحدة فقط (=1) لكل حركة.',
  'STOCK_MOVEMENT.INSUFFICIENT_LOT_STOCK':
    'المخزون غير كافٍ في الدُفعة المحددة: الكمية المطلوبة {requested}، والمتاح في هذا الموقع {available} فقط.',
  'STOCK_MOVEMENT.INSUFFICIENT_LOT_TRACKED_STOCK':
    'المخزون غير كافٍ عبر جميع الدُفعات: الكمية المطلوبة {requested}، والمتاح في هذا الموقع {available} فقط عبر كل الدُفعات.',
  'STOCK_MOVEMENT.INSUFFICIENT_UNEXPIRED_STOCK':
    'المتاح غير منتهي الصلاحية من "{name}" هو {available} فقط (ويوجد {expired} منتهي الصلاحية لا يُباع)، والمطلوب {requested}.',
  'STOCK_MOVEMENT.LOT_EXPIRED': 'الدفعة "{lotNumber}" من "{name}" منتهية الصلاحية ولا يمكن بيعها.',
  'STOCK_MOVEMENT.LOT_NOT_FOUND': 'الدفعة "{lotNumber}" غير موجودة للصنف "{name}".',
  'STOCK_MOVEMENT.LOTS_QUANTITY_MISMATCH': 'مجموع كميات الدفعات المختارة لـ "{name}" هو {total} بينما كمية السطر {quantity}.',
  'STOCK_MOVEMENT.LOTS_NOT_TRACKED': 'الصنف "{name}" لا يُتتبع بالدفعات، فلا يجوز تحديد دفعات له.',
  'PRODUCT_UNIT.TOO_MANY': 'الحد الأقصى {max} وحدات إضافية للصنف.',
  'PRODUCT_UNIT.SERIAL_NOT_ALLOWED': 'الأصناف ذات الأرقام التسلسلية تُباع وتُشترى بالقطعة فقط، ولا يمكن إضافة وحدات لها.',
  'PRODUCT_UNIT.SAME_AS_BASE': 'هذه هي الوحدة الأساسية للصنف بالفعل — أضف الوحدات الأخرى فقط (كرتونة، شكارة…).',
  'PRODUCT_UNIT.DUPLICATE': 'نفس الوحدة مكررة.',
  'PRODUCT_UNIT.INVALID_FACTOR': 'عدد الوحدات الأساسية في الوحدة يجب أن يكون رقمًا موجبًا.',
  'PRODUCT_UNIT.NEGATIVE_PRICE': 'لا يمكن أن يكون السعر بالسالب.',
  'PRODUCT_UNIT.MULTIPLE_DEFAULTS': 'وحدة واحدة فقط تكون افتراضية للبيع، وواحدة للشراء.',
  'DOCUMENT.UNIT_NOT_ALLOWED': 'الوحدة المختارة غير معرّفة للصنف "{name}" — عرّفها من «الوحدات والأسعار» في شاشة المنتجات.',
  'DELIVERY.INSUFFICIENT_STOCK': 'لا يوجد رصيد كافٍ لتأكيد التسليم — {details}.',
  'PURCHASE_RETURN.INSUFFICIENT_STOCK': 'لا يوجد رصيد كافٍ لتأكيد مرتجع المشتريات — {details}.',
  'STOCK_COUNT.NOT_DRAFT': 'المستند "{number}" لم يعد مسودة، ولا يمكن تعديله.',
  'STOCK_COUNT.TOO_MANY_LINES': 'الحد الأقصى {max} سطر في المرة الواحدة.',
  'STOCK_COUNT.LOCATION_NOT_IN_WAREHOUSE': 'الموقع المختار لا يتبع مخزن هذا المستند.',
  'STOCK_COUNT.LOT_NOT_TRACKED': 'الصنف "{name}" لا يُتتبع بالدفعات، فلا يجوز تحديد دفعة له.',
  'STOCK_COUNT.LOT_REQUIRED': 'الصنف "{name}" يُتتبع بالدفعات/الأرقام التسلسلية — أدخل رقم الدفعة أو الرقم التسلسلي.',
  'STOCK_COUNT.NEGATIVE_QUANTITY': 'لا يمكن أن تكون الكمية المعدودة بالسالب.',
  'STOCK_COUNT.SERIAL_QUANTITY': 'الرقم التسلسلي "{lotNumber}" كميته 0 أو 1 فقط.',
  'STOCK_COUNT.NEGATIVE_COST': 'لا يمكن أن تكون تكلفة الوحدة بالسالب.',
  'STOCK_COUNT.LOAD_ONLY_STOCKTAKE': 'تحميل الأصناف من الرصيد الحالي متاح للجرد فقط.',
  'STOCK_COUNT.NOTHING_TO_POST': 'لا يوجد ما يُرحَّل — لم يتم إدخال كمية معدودة لأي سطر.',
  'STOCK_COUNT.OPENING_COST_REQUIRED': 'أدخل تكلفة الوحدة للصنف "{name}" في رصيد أول المدة.',
  'REPORT.INVALID_PERIOD': 'تاريخ البداية يجب أن يكون قبل تاريخ النهاية.',
  'GOODS_RECEIPT.LOTS_REQUIRED': 'هذا الصنف يُتتبع بالدفعات — أدخل رقم الدفعة وتاريخ الصلاحية للكمية المستلمة.',
  'GOODS_RECEIPT.SERIALS_REQUIRED': 'هذا الصنف يُتتبع بالأرقام التسلسلية — أدخل رقمًا تسلسليًا لكل وحدة مستلمة.',
  'GOODS_RECEIPT.INVALID_LOT': 'كل دفعة تحتاج رقمًا وكمية أكبر من صفر.',
  'GOODS_RECEIPT.SERIAL_QUANTITY_MUST_BE_ONE': 'الرقم التسلسلي "{lotNumber}" يجب أن تكون كميته 1.',
  'GOODS_RECEIPT.DUPLICATE_SERIAL': 'الرقم التسلسلي "{lotNumber}" مُدخل أكثر من مرة.',
  'GOODS_RECEIPT.LOT_EXPIRY_CONFLICT': 'الدفعة "{lotNumber}" مُدخلة مرتين بتاريخي صلاحية مختلفين.',
  'GOODS_RECEIPT.LOTS_QUANTITY_MISMATCH': 'مجموع كميات الدفعات {total} لا يساوي الكمية المستلمة {quantity}.',
  'GOODS_RECEIPT.LOTS_NOT_TRACKED': 'هذا الصنف لا يُتتبع بالدفعات، فلا يجوز إدخال دفعات له.',
  'GOODS_RECEIPT.EXCHANGE_RATE_REQUIRED':
    'أمر الشراء بعملة {currency} ولا يوجد سعر صرف لها بتاريخ {date} أو قبله — اكتب سعر الصرف في إذن الاستلام أو أضفه من أسعار الصرف.',
  'GOODS_RECEIPT.MIXED_CURRENCIES': 'لا يمكن أن يجمع إذن استلام واحد أكثر من عملة أجنبية ({currencies}).',
  'LANDED_COST.CURRENCY_MISMATCH': 'عملة التكلفة الإضافية لازم تكون نفس عملة تقييم المخزون ({currency}).',
  'DELIVERY.INVALID_LOT': 'كل دفعة مختارة تحتاج رقمًا وكمية أكبر من صفر.',
  'DELIVERY.LOTS_QUANTITY_MISMATCH': 'مجموع كميات الدفعات المختارة {total} لا يساوي الكمية المسلّمة {quantity}.',

  // ---- Purchases module ----
  'SUPPLIER.DUPLICATE_CODE': 'يوجد مورّد آخر بنفس الرمز "{value}" بالفعل.',
  'RFQ.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي طلب عرض السعر (RFQ) على سطر واحد على الأقل.',
  'RFQ.AT_LEAST_ONE_SUPPLIER_REQUIRED': 'يجب دعوة مورّد واحد على الأقل لتقديم عرض سعر على طلب عرض السعر (RFQ).',
  'RFQ.SOURCE_REQUISITION_NOT_APPROVED':
    'طلب الشراء "{id}" في حالة "{status}"، وليس "معتمد" — لا يمكن إنشاء طلب عرض سعر إلا من طلب شراء معتمد.',
  'RFQ.LINE_OR_SUPPLIER_NOT_FOUND': 'أحد أنواع المنتجات أو الموردين المحددين غير موجود.',
  'RFQ.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لطلبات عروض الأسعار بعد. يرجى إنشاء تسلسل لنوع المستند "request_for_quotation" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'RFQ.NOT_EDITABLE': 'طلب عرض السعر "{id}" في حالة "{status}" ولم يعد قابلاً للتعديل.',
  'RFQ.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل طلب عرض السعر "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'RFQ.NOT_DELETABLE': 'طلب عرض السعر "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'RFQ.HAS_SUPPLIER_QUOTATIONS': 'لا يمكن حذف طلب عرض السعر "{id}" — توجد عروض أسعار من الموردين مرتبطة به بالفعل.',
  'SUPPLIER_QUOTATION.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي عرض سعر المورّد على سطر واحد على الأقل.',
  'SUPPLIER_QUOTATION.RFQ_NOT_SENT':
    'طلب عرض السعر "{rfqId}" في حالة "{status}"، وليس "مُرسل" — لا يمكن تسجيل عرض سعر إلا لطلب تم إرساله فعليًا للموردين.',
  'SUPPLIER_QUOTATION.SUPPLIER_NOT_INVITED':
    'المورّد "{supplierId}" لم تتم دعوته لتقديم عرض سعر على طلب عرض السعر "{rfqId}".',
  'SUPPLIER_QUOTATION.ALREADY_EXISTS_FOR_SUPPLIER':
    'المورّد "{supplierId}" لديه بالفعل عرض سعر مسجل على طلب عرض السعر "{rfqId}" — يرجى تعديله بدلاً من إنشاء عرض جديد.',
  'SUPPLIER_QUOTATION.NOT_EDITABLE': 'عرض سعر المورّد "{id}" في حالة "{status}" ولم يعد قابلاً للتعديل.',
  'SUPPLIER_QUOTATION.NOT_SELECTABLE':
    'عرض سعر المورّد "{id}" في حالة "{status}"، وليس "مستلم" — يمكن اختيار العروض المعلّقة فقط.',
  'SUPPLIER_QUOTATION.NOT_REJECTABLE':
    'عرض سعر المورّد "{id}" في حالة "{status}"، وليس "مستلم" — يمكن رفض العروض المعلّقة فقط.',
  'SUPPLIER_QUOTATION.NOT_DELETABLE': 'عرض سعر المورّد "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'PURCHASE_ORDER.AMBIGUOUS_SOURCE': 'يجب تحديد إما عرض سعر مصدر (sourceQuotationId) أو مورّد وسطور مباشرة — وليس كليهما معًا.',
  'PURCHASE_ORDER.SOURCE_QUOTATION_NOT_SELECTED':
    'عرض سعر المورد "{id}" في حالة "{status}"، وليس "مختار" — لا يمكن إنشاء أمر شراء إلا من عرض سعر تم اختياره.',
  'PURCHASE_ORDER.MISSING_SOURCE': 'يجب تحديد عرض سعر مصدر، أو مورّد مع سطر واحد على الأقل، لإنشاء أمر شراء.',
  'PURCHASE_ORDER.MULTIPLE_CURRENCIES': 'تعذّر إنشاء المستند: {reason}',
  'PURCHASE_ORDER.MULTI_CURRENCY_DISABLED':
    'لا يمكن استخدام عملة "{currency}" لأن عملة هذا المستأجر هي "{tenantCurrency}" — يجب تفعيل تعدد العملات من الإعدادات ← الموديولات أولًا.',
  'PURCHASE_ORDER.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لأوامر الشراء بعد. يرجى إنشاء تسلسل لنوع المستند "purchase_order" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'PURCHASE_ORDER.NOT_EDITABLE': 'أمر الشراء "{id}" في حالة "{status}" ولم يعد قابلاً للتعديل.',
  'PURCHASE_ORDER.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي أمر الشراء على سطر واحد على الأقل.',
  'PURCHASE_ORDER.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل أمر الشراء "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'PURCHASE_ORDER.NOT_DELETABLE': 'أمر الشراء "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'PURCHASE_REQUISITION.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي طلب الشراء على سطر واحد على الأقل.',
  'PURCHASE_REQUISITION.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لطلبات الشراء بعد. يرجى إنشاء تسلسل لنوع المستند "purchase_requisition" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'PURCHASE_REQUISITION.NOT_EDITABLE':
    'طلب الشراء "{id}" في حالة "{status}" ولم يعد قابلاً للتعديل — يمكن تعديل الطلبات في حالة المسودة فقط.',
  'PURCHASE_REQUISITION.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل طلب الشراء "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'PURCHASE_REQUISITION.NOT_DELETABLE':
    'طلب الشراء "{id}" في حالة "{status}" ولا يمكن حذفه — يمكن حذف الطلبات في حالة المسودة أو الملغاة فقط.',
  'PURCHASE_RETURN.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي مرتجع الشراء على سطر واحد على الأقل.',
  'PURCHASE_RETURN.GOODS_RECEIPT_NOT_CONFIRMED':
    'إذن الاستلام "{id}" في حالة "{status}" — لا يمكن إرجاع بضاعة إلا مقابل إذن استلام مؤكد (وصل فعليًا إلى المخزون).',
  'PURCHASE_RETURN.RECEIPT_LINE_NOT_FOUND': 'سطر إذن الاستلام "{lineId}" غير موجود ضمن إذن الاستلام "{goodsReceiptId}".',
  'PURCHASE_RETURN.QUANTITY_EXCEEDS_REMAINING':
    'لا يمكن إرجاع {quantityReturned} مقابل سطر إذن الاستلام "{lineId}" — المتبقي القابل للإرجاع {remaining} فقط (المستلم {quantityReceived}، تم إرجاع {returned} سابقًا).',
  'PURCHASE_RETURN.RECEIPT_OR_LINE_NOT_FOUND': 'إذن الاستلام أو سطره المحدد غير موجود.',
  'PURCHASE_RETURN.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لمرتجعات الشراء بعد. يرجى إنشاء تسلسل لنوع المستند "purchase_return" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'PURCHASE_RETURN.NOT_CONFIRMABLE': 'لا يمكن تأكيد مرتجع الشراء "{id}" من حالته الحالية "{status}" (متوقع "مسودة").',
  'PURCHASE_RETURN.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل مرتجع الشراء "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'PURCHASE_RETURN.NOT_DELETABLE': 'مرتجع الشراء "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'GOODS_RECEIPT.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي إذن استلام البضاعة على سطر واحد على الأقل.',
  'GOODS_RECEIPT.PURCHASE_ORDER_NOT_RECEIVABLE':
    'أمر الشراء "{id}" في حالة "{status}" — لا يمكن استلام بضاعة إلا مقابل أمر شراء مؤكد (أو مستلم جزئيًا).',
  'GOODS_RECEIPT.PURCHASE_ORDER_LINE_NOT_FOUND': 'سطر أمر الشراء "{lineId}" غير موجود ضمن أمر الشراء "{purchaseOrderId}".',
  'GOODS_RECEIPT.QUANTITY_EXCEEDS_REMAINING':
    'لا يمكن استلام {quantityReceived} مقابل سطر أمر الشراء "{lineId}" — المتبقي القابل للاستلام {remaining} فقط (الكمية المطلوبة {ordered}، تم استلام {received} سابقًا).',
  'GOODS_RECEIPT.PO_OR_LINE_OR_WAREHOUSE_NOT_FOUND': 'أمر الشراء أو سطر أمر الشراء أو المستودع المحدد غير موجود.',
  'GOODS_RECEIPT.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لأذون استلام البضاعة بعد. يرجى إنشاء تسلسل لنوع المستند "goods_receipt" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'GOODS_RECEIPT.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل إذن الاستلام "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'GOODS_RECEIPT.NOT_CONFIRMABLE': 'لا يمكن تأكيد إذن الاستلام "{id}" من حالته الحالية "{status}" (متوقع "مسودة").',
  'GOODS_RECEIPT.NOT_DELETABLE': 'إذن الاستلام "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'PURCHASE_INVOICE.MISSING_DIRECT_SOURCE':
    'يجب تحديد أمر شراء، أو مورّد مع سطر مباشر واحد على الأقل، لإنشاء فاتورة شراء.',
  'PURCHASE_INVOICE.AMBIGUOUS_SOURCE': 'يجب تحديد إما أمر شراء وسطوره أو مورّد وسطور مباشرة — وليس كليهما معًا.',
  'PURCHASE_INVOICE.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن تحتوي فاتورة الشراء على سطر واحد على الأقل.',
  'PURCHASE_INVOICE.PURCHASE_ORDERS_REQUIRED':
    'ميزة أوامر الشراء مفعّلة لهذا المستأجر — يجب إنشاء أمر شراء أولاً ثم إصدار الفاتورة عليه.',
  'PURCHASE_INVOICE.PURCHASE_ORDER_NOT_INVOICEABLE':
    'أمر الشراء "{id}" في حالة "{status}" — يمكن إصدار فاتورة فقط لأمر شراء مؤكد.',
  'PURCHASE_INVOICE.PURCHASE_ORDER_LINE_NOT_FOUND': 'سطر أمر الشراء "{lineId}" غير موجود ضمن أمر الشراء "{purchaseOrderId}".',
  'PURCHASE_INVOICE.QUANTITY_EXCEEDS_REMAINING':
    'لا يمكن إصدار فاتورة بكمية {quantityInvoiced} مقابل سطر أمر الشراء "{lineId}" — المتبقي القابل للفوترة {remaining} فقط (الكمية المطلوبة {ordered}، تم فوترة {invoiced} سابقًا).',
  'PURCHASE_INVOICE.MULTIPLE_CURRENCIES': 'تعذّر إنشاء المستند: {reason}',
  'PURCHASE_INVOICE.MULTI_CURRENCY_DISABLED':
    'لا يمكن استخدام عملة "{currency}" لأن عملة هذا المستأجر هي "{tenantCurrency}" — يجب تفعيل تعدد العملات من الإعدادات ← الموديولات أولًا.',
  'PURCHASE_INVOICE.WAREHOUSE_REQUIRED':
    'ميزة أذون استلام البضاعة معطّلة لهذا المستأجر، لذا يجب أن تسجّل هذه الفاتورة حركة المخزون التي كان سيسجلها إذن الاستلام — يرجى تحديد المستودع (warehouseId).',
  'PURCHASE_INVOICE.SOURCE_NOT_FOUND': 'أمر الشراء أو سطره أو المورّد أو المستودع المحدد غير موجود.',
  'PURCHASE_INVOICE.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لفواتير الشراء بعد. يرجى إنشاء تسلسل لنوع المستند "purchase_invoice" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'PURCHASE_INVOICE.NOT_POSTABLE': 'لا يمكن ترحيل فاتورة الشراء "{id}" من حالتها الحالية "{status}" (متوقع "مسودة").',
  'PURCHASE_INVOICE.EXCHANGE_RATE_MISSING':
    'فاتورة الشراء بعملة {currency} ولا يوجد سعر صرف لها مقابل {tenantCurrency} بتاريخ {date} أو قبله — أضف سعر الصرف من أسعار الصرف ثم رحّل الفاتورة.',
  'PURCHASE_INVOICE.NO_LINES': 'فاتورة الشراء "{id}" لا تحتوي على أي سطور ولا يمكن ترحيلها.',
  'PURCHASE_INVOICE.NOT_CANCELLABLE':
    'لا يمكن إلغاء فاتورة الشراء "{id}" من حالتها الحالية "{status}" (متوقع "مسودة") — الفاتورة المرحّلة مستند محاسبي نهائي؛ عكسها يتطلب قيدًا عكسيًا محاسبيًا حقيقيًا، لا إلغاءً بسيطًا.',
  'PURCHASE_INVOICE.NOT_DELETABLE': 'فاتورة الشراء "{id}" في حالة "{status}" ولا يمكن حذفها.',
  'PURCHASE_INVOICE.DUPLICATE_SUPPLIER_NUMBER':
    'رقم فاتورة المورّد "{value}" متسجّل قبل كده على فاتورة الشراء "{invoiceNumber}" لنفس المورّد — اتأكد إنها مش نفس الفاتورة.',
  'PURCHASE_ORDER.HAS_DOCUMENTS': 'أمر الشراء عليه مستند "{documentNumber}" — ألغيه الأول وبعدين ألغي الأمر.',
  'SUPPLIER_QUOTATION.ALREADY_ORDERED': 'عرض سعر المورّد ده اتحوّل قبل كده لأمر الشراء "{poNumber}" — ألغي الأمر ده لو عايز تعمل أمر جديد.',
  'SUPPLIER_QUOTATION.RFQ_NOT_OPEN': 'طلب عرض السعر في حالة "{status}" — مينفعش تختار عرض سعر إلا على طلب متبعت ولسه مفتوح.',
  'PURCHASE.CURRENCY_MISMATCH': 'المبلغ بعملة "{currency}" وأمر الشراء بعملة "{orderCurrency}" — استخدم عملة الأمر.',

  // ---- Sales module ----
  'CUSTOMER.DUPLICATE_CODE': 'يوجد عميل آخر بنفس الرمز "{value}" بالفعل.',
  'CUSTOMER.CREDIT_LIMIT_EXCEEDED':
    'العملية دي هتخلّي مديونية العميل {exposure} {currency}، وده أكتر من حد الائتمان بتاعه ({limit} {currency}). محتاج صلاحية تجاوز حد الائتمان أو تحصيل جزء من المديونية الأول.',
  'CUSTOMER.CANNOT_DELETE_SYSTEM_DEFAULT': 'العميل "{name}" هو عميل "زائر" الافتراضي في النظام ولا يمكن حذفه.',
  'ETA_CREDENTIALS.MISSING_REQUIRED_FIELDS': 'لا يمكن تفعيل الفوترة الإلكترونية (ETA): الحقول التالية ناقصة: {missing}.',
  'QUOTATION.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي عرض السعر على سطر واحد على الأقل.',
  'QUOTATION.MULTIPLE_CURRENCIES': 'تعذّر إنشاء المستند: {reason}',
  'QUOTATION.MULTI_CURRENCY_DISABLED':
    'لا يمكن استخدام عملة "{currency}" لأن عملة هذا المستأجر هي "{tenantCurrency}" — يجب تفعيل تعدد العملات من الإعدادات ← الموديولات أولًا.',
  'QUOTATION.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لعروض الأسعار بعد. يرجى إنشاء تسلسل لنوع المستند "quotation" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'QUOTATION.NOT_EDITABLE': 'عرض السعر "{id}" في حالة "{status}" ولم يعد قابلاً للتعديل.',
  'QUOTATION.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل عرض السعر "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'QUOTATION.NOT_DELETABLE': 'عرض السعر "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'SALES_ORDER.AMBIGUOUS_SOURCE':
    'يجب تحديد إما عرض سعر مصدر (sourceQuotationId) أو عميل وسطور مباشرة — وليس كليهما معًا.',
  'SALES_ORDER.HAS_DOCUMENTS': 'أمر البيع عليه مستند "{documentNumber}" — ألغيه الأول وبعدين ألغي الأمر.',
  'SALES_ORDER.QUOTATION_ALREADY_CONVERTED': 'عرض السعر ده اتحوّل قبل كده لأمر البيع "{orderNumber}".',
  'SALES_ORDER.QUOTATION_EXPIRED': 'عرض السعر انتهت صلاحيته يوم {validUntil}.',
  'SALES_ORDER.SOURCE_QUOTATION_NOT_ACCEPTED':
    'عرض السعر "{id}" في حالة "{status}"، وليس "مقبول" — لا يمكن إنشاء أمر بيع إلا من عرض سعر مقبول.',
  'SALES_ORDER.MISSING_SOURCE': 'يجب تحديد عرض سعر مصدر، أو عميل مع سطر واحد على الأقل، لإنشاء أمر بيع.',
  'SALES_ORDER.MULTIPLE_CURRENCIES': 'تعذّر إنشاء المستند: {reason}',
  'SALES_ORDER.MULTI_CURRENCY_DISABLED':
    'لا يمكن استخدام عملة "{currency}" لأن عملة هذا المستأجر هي "{tenantCurrency}" — يجب تفعيل تعدد العملات من الإعدادات ← الموديولات أولًا.',
  'SALES_ORDER.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لأوامر البيع بعد. يرجى إنشاء تسلسل لنوع المستند "sales_order" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'SALES_ORDER.INVALID_DISCOUNT': 'تعذّر تطبيق الخصم: {reason}',
  'SALES_ORDER.NOT_EDITABLE': 'أمر البيع "{id}" في حالة "{status}" ولم يعد قابلاً للتعديل.',
  'SALES_ORDER.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي أمر البيع على سطر واحد على الأقل.',
  'SALES_ORDER.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل أمر البيع "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'SALES_ORDER.NOT_DELETABLE': 'أمر البيع "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'SALES_RETURN.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي مرتجع البيع على سطر واحد على الأقل.',
  'SALES_RETURN.DELIVERY_NOT_CONFIRMED':
    'إذن التسليم "{id}" في حالة "{status}" — لا يمكن إرجاع بضاعة إلا مقابل إذن تسليم مؤكد (تم شحنه فعليًا).',
  'SALES_RETURN.DELIVERY_LINE_NOT_FOUND': 'سطر إذن التسليم "{lineId}" غير موجود ضمن إذن التسليم "{deliveryId}".',
  'SALES_RETURN.QUANTITY_EXCEEDS_REMAINING':
    'لا يمكن إرجاع {quantityReturned} مقابل سطر إذن التسليم "{lineId}" — المتبقي القابل للإرجاع {remaining} فقط (تم تسليم {quantityDelivered}، تم إرجاع {returned} سابقًا).',
  'SALES_RETURN.DELIVERY_OR_LINE_NOT_FOUND': 'إذن التسليم أو سطره المحدد غير موجود.',
  'SALES_RETURN.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لمرتجعات البيع بعد. يرجى إنشاء تسلسل لنوع المستند "sales_return" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'SALES_RETURN.NOT_CONFIRMABLE': 'لا يمكن تأكيد مرتجع البيع "{id}" من حالته الحالية "{status}" (متوقع "مسودة").',
  'SALES_RETURN.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل مرتجع البيع "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'SALES_RETURN.NOT_DELETABLE': 'مرتجع البيع "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'DELIVERY.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي إذن التسليم على سطر واحد على الأقل.',
  'DELIVERY.SALES_ORDER_NOT_DELIVERABLE':
    'أمر البيع "{id}" في حالة "{status}" — يمكن تسليم البضاعة فقط مقابل أمر بيع مؤكد (أو مُسلَّم جزئيًا).',
  'DELIVERY.SALES_ORDER_LINE_NOT_FOUND': 'سطر أمر البيع "{lineId}" غير موجود ضمن أمر البيع "{salesOrderId}".',
  'DELIVERY.QUANTITY_EXCEEDS_REMAINING':
    'لا يمكن تسليم {quantityDelivered} مقابل سطر أمر البيع "{lineId}" — المتبقي القابل للتسليم {remaining} فقط (الكمية المطلوبة {ordered}، تم تسليم {delivered} سابقًا).',
  'DELIVERY.SALES_ORDER_OR_LINE_OR_WAREHOUSE_NOT_FOUND': 'أمر البيع أو سطره أو المستودع المحدد غير موجود.',
  'DELIVERY.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لأذون التسليم بعد. يرجى إنشاء تسلسل لنوع المستند "delivery" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'DELIVERY.INVALID_STATUS_TRANSITION':
    'لا يمكن نقل إذن التسليم "{id}" إلى الحالة "{to}" من حالته الحالية "{from}" (الحالات المتوقعة: {expected}).',
  'DELIVERY.NOT_CONFIRMABLE': 'لا يمكن تأكيد إذن التسليم "{id}" من حالته الحالية "{status}" (متوقع "مسودة").',
  'DELIVERY.NOT_DELETABLE': 'إذن التسليم "{id}" في حالة "{status}" ولا يمكن حذفه.',
  'SALES_CREDIT_NOTE.DELIVERY_LINE_NOT_FOUND':
    'سطر إذن التسليم "{lineId}" المرتبط بسطر مرتجع البيع "{returnLineId}" غير موجود.',
  'SALES_CREDIT_NOTE.SALES_ORDER_LINE_NOT_FOUND':
    'سطر أمر البيع "{lineId}" المرتبط بسطر إذن التسليم "{deliveryLineId}" غير موجود.',
  'SALES_CREDIT_NOTE.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن يحتوي إشعار الدائن على سطر واحد على الأقل.',
  'SALES_CREDIT_NOTE.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لإشعارات الدائن بعد. يرجى إنشاء تسلسل لنوع المستند "sales_credit_note" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'PAYMENT.ALLOCATION_CURRENCY_MISMATCH':
    'عملة التخصيص "{allocationCurrency}" لا تطابق عملة الدفعة نفسها "{paymentCurrency}" — لا يدعم هذا النظام تحويل العملات.',
  'PAYMENT.ALLOCATION_EXCEEDS_AVAILABLE':
    'إجمالي المبلغ المخصَّص ({requested}) يتجاوز المبلغ المتاح للتخصيص ({available}).',
  'PAYMENT.INVOICE_NOT_POSTED': 'فاتورة البيع "{id}" في حالة "{status}" — يمكن استلام دفعة فقط مقابل فاتورة مرحّلة.',
  'COMPANY_LOGO.TYPE': 'اللوجو لازم يكون صورة PNG أو JPEG أو WebP.',
  'COMPANY_LOGO.TOO_LARGE': 'حجم اللوجو لازم يكون 1 ميجا أو أقل.',
  'TAX.RULE_NOT_USABLE': 'الضريبة "{name}" غير متاحة هنا (موقوفة أو مش مخصصة لهذا النوع من المستندات).',
  'TAX.DUPLICATE_KIND': 'السطر الواحد ينفع يبقى عليه ضريبة واحدة بس من كل نوع.',
  'PAYMENT.BANK_ACCOUNT_FOR_CASH': 'الدفع النقدي لا يمر بحساب بنكي — اختر طريقة دفع أخرى أو احذف الحساب البنكي.',
  'PAYMENT.BANK_ACCOUNT_UNUSABLE': 'الحساب البنكي المختار غير موجود أو موقوف.',
  'PAYMENT.BANK_ACCOUNT_CURRENCY': 'الحساب البنكي "{name}" بعملة {accountCurrency} والدفعة بعملة {currency}.',
  'PAYMENT.INVOICE_CUSTOMER_MISMATCH': 'فاتورة البيع "{invoiceId}" لا تخص العميل "{customerId}".',
  'PAYMENT.INVOICE_CURRENCY_MISMATCH': 'عملة التخصيص "{requestedCurrency}" لا تطابق عملة فاتورة البيع "{invoiceCurrency}".',
  'PAYMENT.ALLOCATION_EXCEEDS_OUTSTANDING':
    'لا يمكن تخصيص {requested} لفاتورة البيع — المتبقي المستحق {outstanding} فقط (الإجمالي {total}، تم سداد {alreadyPaid} سابقًا).',
  'PAYMENT.CUSTOMER_OR_INVOICE_NOT_FOUND': 'العميل أو فاتورة البيع المحددة غير موجودة.',
  'PAYMENT.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد للدفعات المستلمة بعد. يرجى إنشاء تسلسل لنوع المستند "payment_received" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'PAYMENT.NOT_POSTABLE': 'لا يمكن ترحيل الدفعة "{id}" من حالتها الحالية "{status}" (متوقع "مسودة").',
  'PAYMENT.AT_LEAST_ONE_ALLOCATION_REQUIRED': 'يجب تحديد تخصيص واحد على الأقل.',
  'PAYMENT.NOT_ALLOCATABLE':
    'لا يمكن تخصيص الدفعة "{id}" — التخصيص متاح فقط للدفعات المرحّلة (الحالة الحالية "{status}").',
  'PAYMENT.NOT_CANCELLABLE':
    'لا يمكن إلغاء الدفعة "{id}" من حالتها الحالية "{status}" (متوقع "مسودة") — الدفعة المرحّلة مستند محاسبي نهائي؛ عكسها يتطلب قيدًا عكسيًا محاسبيًا حقيقيًا، لا إلغاءً بسيطًا.',
  'PAYMENT.NOT_DELETABLE': 'الدفعة "{id}" في حالة "{status}" ولا يمكن حذفها.',
  'SUPPLIER_PAYMENT.ALLOCATION_CURRENCY_MISMATCH':
    'عملة التخصيص "{allocationCurrency}" لا تطابق عملة الدفعة نفسها "{paymentCurrency}" — لا يدعم هذا النظام تحويل العملات.',
  'SUPPLIER_PAYMENT.ALLOCATION_EXCEEDS_AVAILABLE':
    'إجمالي المبلغ المخصَّص ({requested}) يتجاوز المبلغ المتاح للتخصيص ({available}).',
  'SUPPLIER_PAYMENT.INVOICE_NOT_POSTED':
    'فاتورة الشراء "{id}" في حالة "{status}" — يمكن السداد فقط مقابل فاتورة شراء مرحّلة.',
  'SUPPLIER_PAYMENT.INVOICE_SUPPLIER_MISMATCH': 'فاتورة الشراء "{invoiceId}" لا تخص المورد "{supplierId}".',
  'SUPPLIER_PAYMENT.INVOICE_CURRENCY_MISMATCH':
    'عملة التخصيص "{requestedCurrency}" لا تطابق عملة فاتورة الشراء "{invoiceCurrency}".',
  'SUPPLIER_PAYMENT.ALLOCATION_EXCEEDS_OUTSTANDING':
    'لا يمكن تخصيص {requested} لفاتورة الشراء — المتبقي المستحق {outstanding} فقط (الإجمالي {total}، تم سداد {alreadyPaid} سابقًا، وإشعارات خصم {debited}).',
  'SUPPLIER_PAYMENT.SUPPLIER_OR_INVOICE_NOT_FOUND': 'المورد أو فاتورة الشراء المحددة غير موجودة.',
  'SUPPLIER_PAYMENT.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لمدفوعات الموردين بعد. يرجى إنشاء تسلسل لنوع المستند "supplier_payment" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'SUPPLIER_PAYMENT.NOT_POSTABLE': 'لا يمكن ترحيل الدفعة "{id}" من حالتها الحالية "{status}" (متوقع "مسودة").',
  'SUPPLIER_PAYMENT.AT_LEAST_ONE_ALLOCATION_REQUIRED': 'يجب تحديد تخصيص واحد على الأقل.',
  'SUPPLIER_PAYMENT.NOT_ALLOCATABLE':
    'لا يمكن تخصيص الدفعة "{id}" — التخصيص متاح فقط للدفعات المرحّلة (الحالة الحالية "{status}").',
  'SUPPLIER_PAYMENT.NOT_CANCELLABLE':
    'لا يمكن إلغاء الدفعة "{id}" من حالتها الحالية "{status}" (متوقع "مسودة") — الدفعة المرحّلة مستند محاسبي نهائي؛ عكسها يتطلب قيدًا عكسيًا، لا إلغاءً بسيطًا.',
  'SUPPLIER_PAYMENT.NOT_DELETABLE': 'الدفعة "{id}" في حالة "{status}" ولا يمكن حذفها.',
  'SUPPLIER_PAYMENT.CHEQUE_NEEDS_BANK': 'الشيك اللي بنصرفه لازم يتسحب على حساب بنكي — اختار خزنة من نوع بنك.',
  'POS_SESSION.CASHIER_ALREADY_HAS_OPEN_SESSION':
    'هذا الكاشير لديه بالفعل جلسة نقطة بيع مفتوحة ("{sessionId}"، فُتحت في {openedAt}). يجب إغلاقها قبل فتح جلسة جديدة.',
  'POS_SESSION.OPENING_CASH_NEGATIVE': 'لا يمكن أن يكون مبلغ النقدية الافتتاحي سالبًا.',
  'POS_SESSION.WAREHOUSE_REQUIRED':
    'يجب تحديد مستودع لفتح جلسة نقطة بيع (عملية البيع في المرحلة الثالثة تسحب المخزون منه).',
  'POS_SESSION.NOT_CLOSABLE': 'لا يمكن إغلاق جلسة نقطة البيع "{id}" — حالتها الحالية "{status}" بالفعل.',
  'POS_SESSION.COUNTED_CASH_NEGATIVE': 'لا يمكن أن يكون مبلغ النقدية المعدود سالبًا.',
  'POS_SALE.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن تحتوي عملية البيع على سطر واحد على الأقل.',
  'POS_SALE.AT_LEAST_ONE_TENDER_REQUIRED': 'يجب تحديد وسيلة دفع واحدة على الأقل لإتمام عملية البيع.',
  'POS_SALE.SESSION_NOT_OPEN':
    'جلسة نقطة البيع "{id}" في حالة "{status}" — يمكن إتمام عملية بيع فقط في جلسة مفتوحة.',
  'POS_SALE.SESSION_MISSING_WAREHOUSE':
    'جلسة نقطة البيع "{id}" ليس لها مستودع محدد ولا يمكن إتمام عملية بيع من خلالها. يرجى إغلاقها وفتح جلسة جديدة.',
  'POS_SALE.MULTIPLE_CURRENCIES': 'تعذّر إتمام عملية البيع: {reason}',
  'POS_SALE.INVALID_DISCOUNT': 'تعذّر تطبيق الخصم: {reason}',
  'POS_SALE.TENDERED_TOTAL_MISMATCH': 'المدفوع ({tendered}) أقل من إجمالي البيع ({total})، أو الدفع بالكارت/المحفظة أكبر من الإجمالي — الزيادة مسموحة في الكاش بس (بترجع باقي).',
  'POS_SALE.SESSION_CURRENCY_MISMATCH': 'كل الأسعار والمدفوعات لازم تكون بعملة الوردية ({currency}).',
  'POS_SALE.NOT_YOUR_SESSION': 'الوردية دي بتاعة كاشير تاني — اقفلها أو بيع فيها بس لو معاك صلاحية الإشراف على نقاط البيع.',
  'POS_SALE.TENDER_NOT_POSITIVE': 'كل مبلغ مدفوع لازم يكون أكبر من صفر.',
  'POS_SALE.NO_WALK_IN_CUSTOMER':
    'لا يوجد عميل "زائر" افتراضي مُعد لهذا المستأجر. يرجى تشغيل أمر db:seed-walk-in-customer، أو تحديد معرّف عميل (customerId) صراحةً.',
  'SALES_INVOICE.MISSING_DIRECT_SOURCE':
    'يجب تحديد أمر بيع، أو عميل مع سطر مباشر واحد على الأقل، لإنشاء فاتورة بيع.',
  'SALES_INVOICE.AMBIGUOUS_SOURCE': 'يجب تحديد إما أمر بيع وسطوره أو عميل وسطور مباشرة — وليس كليهما معًا.',
  'SALES_INVOICE.AT_LEAST_ONE_LINE_REQUIRED': 'يجب أن تحتوي فاتورة البيع على سطر واحد على الأقل.',
  // ---- installment schedules (migration 0111) & document share links ----
  'SALES_INVOICE_INSTALLMENTS.EMPTY_INVOICE': 'الفاتورة مالهاش قيمة عشان تتقسط.',
  'SALES_INVOICE_INSTALLMENTS.INVALID_COUNT': 'عدد الأقساط لازم يكون من 1 لـ {max}، ومبلغ كل قسط أكبر من صفر.',
  'SALES_INVOICE_INSTALLMENTS.INVALID_INTERVAL': 'المدة بين الأقساط لازم تكون من شهر لـ 12 شهر.',
  'SALES_INVOICE_INSTALLMENTS.INVALID_DATE': 'تاريخ استحقاق قسط غير صحيح.',
  'SALES_INVOICE_INSTALLMENTS.INVALID_AMOUNT': 'مبلغ كل قسط لازم يكون أكبر من صفر.',
  'SALES_INVOICE_INSTALLMENTS.DOWN_PAYMENT_TOO_LARGE': 'المقدم لازم يكون أقل من إجمالي الفاتورة.',
  'SALES_INVOICE_INSTALLMENTS.SUM_MISMATCH': 'مجموع الأقساط لازم يساوي إجمالي الفاتورة بالظبط.',
  'SALES_INVOICE_INSTALLMENTS.INVOICE_CANCELLED': 'مينفعش تعمل جدول أقساط لفاتورة ملغاة.',
  'SALES_INVOICE_INSTALLMENTS.ALREADY_COLLECTED': 'اتحصّل مبلغ على الفاتورة دي بالفعل، فجدول الأقساط اتقفل ومينفعش يتعدل.',
  'DOCUMENT_SHARE.INVALID_LINK': 'الرابط ده غير صالح أو انتهت صلاحيته.',
  'DOCUMENT_SHARE.CANCELLED': 'مينفعش تشارك مستند ملغي.',
  'SALES_INVOICE.SALES_ORDERS_REQUIRED':
    'ميزة أوامر البيع مفعّلة لهذا المستأجر — يجب إنشاء أمر بيع أولاً ثم إصدار الفاتورة عليه.',
  'SALES_INVOICE.SALES_ORDER_NOT_INVOICEABLE':
    'أمر البيع "{id}" في حالة "{status}" — يمكن إصدار فاتورة فقط لأمر بيع مؤكد.',
  'SALES_INVOICE.SALES_ORDER_LINE_NOT_FOUND': 'سطر أمر البيع "{lineId}" غير موجود ضمن أمر البيع "{salesOrderId}".',
  'SALES_INVOICE.QUANTITY_EXCEEDS_DELIVERED': 'مينفعش تفوتر {quantityInvoiced}: المتسلّم ومش متفوتر {remaining} بس (اتسلّم {delivered} واتفوتر {invoiced}). سياسة الفوترة "حسب المسلّم" مفعّلة في الإعدادات.',
  'SALES_INVOICE.QUANTITY_EXCEEDS_REMAINING':
    'لا يمكن إصدار فاتورة بكمية {quantityInvoiced} مقابل سطر أمر البيع "{lineId}" — المتبقي القابل للفوترة {remaining} فقط (الكمية المطلوبة {ordered}، تم فوترة {invoiced} سابقًا).',
  'SALES_INVOICE.MULTIPLE_CURRENCIES': 'تعذّر إنشاء المستند: {reason}',
  'SALES_INVOICE.MULTI_CURRENCY_DISABLED':
    'لا يمكن استخدام عملة "{currency}" لأن عملة هذا المستأجر هي "{tenantCurrency}" — يجب تفعيل تعدد العملات من الإعدادات ← الموديولات أولًا.',
  'SALES_INVOICE.WAREHOUSE_REQUIRED':
    'ميزة أذون التسليم معطّلة لهذا المستأجر، لذا يجب أن تسجّل هذه الفاتورة حركة المخزون التي كان سيسجلها إذن التسليم — يرجى تحديد المستودع (warehouseId).',
  'SALES_INVOICE.SOURCE_NOT_FOUND': 'أمر البيع أو سطره أو العميل أو المستودع المحدد غير موجود.',
  'SALES_INVOICE.NO_NUMBERING_SEQUENCE':
    'لا يوجد تسلسل ترقيم مُعد لفواتير البيع بعد. يرجى إنشاء تسلسل لنوع المستند "sales_invoice" من الإعدادات ← تسلسلات الترقيم أولاً.',
  'SALES_INVOICE.NOT_POSTABLE': 'لا يمكن ترحيل فاتورة البيع "{id}" من حالتها الحالية "{status}" (متوقع "مسودة").',
  'SALES_INVOICE.NO_LINES': 'فاتورة البيع "{id}" لا تحتوي على أي سطور ولا يمكن ترحيلها.',
  'SALES_INVOICE.NOT_CANCELLABLE':
    'لا يمكن إلغاء فاتورة البيع "{id}" من حالتها الحالية "{status}" (متوقع "مسودة") — الفاتورة المرحّلة مستند محاسبي نهائي؛ عكسها يتطلب قيدًا عكسيًا محاسبيًا حقيقيًا، لا إلغاءً بسيطًا.',
  'SALES_INVOICE.NOT_DELETABLE': 'فاتورة البيع "{id}" في حالة "{status}" ولا يمكن حذفها.',

  // ---- Accounting module ----
  'CHART_OF_ACCOUNT.DUPLICATE_CODE': 'يوجد حساب آخر بنفس الرمز "{value}" بالفعل.',
  'CHART_OF_ACCOUNT.PARENT_NOT_GROUP': '"{code} — {name}" ليس حساب مجموعة (تجميعي) ولا يمكن أن يحتوي على حسابات فرعية.',
  'CHART_OF_ACCOUNT.CANNOT_DEACTIVATE_ROOT': '"{code} — {name}" هو أحد الحسابات الجذرية الخمسة ولا يمكن إلغاء تفعيله.',
  'CHART_OF_ACCOUNT.CANNOT_DELETE_ROOT': '"{code} — {name}" هو حساب جذري ولا يمكن حذفه.',
  'CHART_OF_ACCOUNT.HAS_CHILD_ACCOUNTS':
    '"{code} — {name}" لا يزال يحتوي على {count} حساب فرعي — يرجى نقلها أو حذفها أولاً.',
  'CHART_OF_ACCOUNT.REFERENCED_ELSEWHERE': '"{code} — {name}" مُستخدم في مكان آخر بالنظام ولا يمكن حذفه.',
  'CHART_OF_ACCOUNT.CANNOT_POST_TO_GROUP':
    '"{code} — {name}" هو حساب مجموعة (تجميعي) في دليل الحسابات ولا يمكن الترحيل إليه مباشرة — يرجى الترحيل إلى أحد حساباته الفرعية.',
  'CHART_OF_ACCOUNT.INACTIVE': '"{code} — {name}" غير مفعّل ولا يمكن الترحيل إليه.',
  'ACCOUNTING_PERIOD.ALREADY_CLOSED': 'الفترة المحاسبية "{name}" مغلقة بالفعل.',
  'ACCOUNTING_PERIOD.ALREADY_OPEN': 'الفترة المحاسبية "{name}" مفتوحة بالفعل.',
  'ACCOUNTING_PERIOD.NO_PERIOD_FOR_DATE':
    'لا توجد فترة محاسبية تغطي تاريخ {date} — يرجى إعداد سنة مالية تغطي هذا التاريخ أولاً.',
  'ACCOUNTING_PERIOD.CLOSED': 'الفترة المحاسبية "{name}" مغلقة — لا يمكن ترحيل قيد بتاريخ {date}.',
  'FISCAL_YEAR.END_BEFORE_START': 'يجب أن يكون تاريخ النهاية بعد تاريخ البداية.',
  'FISCAL_YEAR.DATE_RANGE_OVERLAPS': 'هذا النطاق الزمني يتداخل مع سنة مالية موجودة بالفعل.',
  'FISCAL_YEAR.ALREADY_CLOSED': 'السنة المالية "{name}" مغلقة بالفعل.',
  'FISCAL_YEAR.PERIODS_STILL_OPEN':
    'لا يمكن إغلاق السنة المالية "{name}" — {count} من فتراتها المحاسبية لا تزال مفتوحة. يرجى إغلاق كل فترة أولاً.',
  'FISCAL_YEAR.ALREADY_OPEN': 'السنة المالية "{name}" مفتوحة بالفعل.',
  'FISCAL_YEAR.CANNOT_DELETE_TOUCHED':
    'لا يمكن حذف السنة المالية "{name}" — تم إغلاقها هي أو إحدى فتراتها في وقت ما بالفعل.',
  'COST_CENTER.DUPLICATE_CODE': 'يوجد مركز تكلفة آخر بنفس الرمز "{value}" بالفعل.',
  'BANK_ACCOUNT.CHART_OF_ACCOUNT_ALREADY_LINKED':
    'يوجد حساب بنكي آخر مرتبط بالفعل بهذا الحساب في دليل الحسابات — كل حساب أستاذ عام يمكن أن يدعم حسابًا بنكيًا واحدًا فقط.',
  'BANK_ACCOUNT.LINE_NOT_ON_ACCOUNT': 'سطر القيد المحاسبي "{lineId}" ليس سطرًا مُرحّلاً على الحساب المرتبط بالحساب البنكي "{name}".',
  'JOURNAL_ENTRY.AT_LEAST_TWO_LINES_REQUIRED': 'يجب أن يحتوي القيد المحاسبي على سطرين على الأقل ليتوازن.',
  'JOURNAL_ENTRY.LINE_MUST_HAVE_ONE_SIDE':
    'يجب أن يحتوي كل سطر في القيد المحاسبي على مبلغ مدين أو دائن واحد فقط — وليس كليهما، ولا يجب أن يكونا فارغين.',
  'JOURNAL_ENTRY.NOT_BALANCED':
    'هذا القيد غير متوازن — إجمالي المدين {totalDebit} {currency}، وإجمالي الدائن {totalCredit} {currency}.',
  'JOURNAL_ENTRY.ACCOUNT_LOCKED': 'الحساب "{account}" بيتحرك من المستندات بس (الشيكات أو المخزون أو أذون الاستلام)، مينفعش عليه قيد يدوي.',
  'JOURNAL_ENTRY.CUSTOMER_REQUIRED': 'السطر اللي على حساب "{account}" لازم تختار فيه العميل.',
  'JOURNAL_ENTRY.SUPPLIER_REQUIRED': 'السطر اللي على حساب "{account}" لازم تختار فيه المورد.',
  'JOURNAL_ENTRY.EMPLOYEE_REQUIRED': 'السطر اللي على حساب "{account}" لازم تختار فيه الموظف.',
  'JOURNAL_ENTRY.TREASURY_REQUIRED': 'السطر اللي على حساب "{account}" لازم تختار فيه الخزينة.',
  'JOURNAL_ENTRY.TREASURY_FOREIGN_CURRENCY': 'الخزينة "{treasury}" بعملة {currency}، والقيد بعملة الشركة. استخدم سند صرف أو قبض للخزينة دي.',
  'JOURNAL_ENTRY.PARTY_NOT_FOUND': 'الطرف اللي اخترته في القيد مش موجود.',
  'JOURNAL_ENTRY.NOT_EDITABLE': 'القيد المحاسبي "{entryNumber}" في حالة "{status}" ولم يعد قابلاً للتعديل.',
  'JOURNAL_ENTRY.NOT_POSTABLE': 'القيد المحاسبي "{entryNumber}" في حالة "{status}" — يمكن ترحيل المسودات فقط.',
  'JOURNAL_ENTRY.POST_NOT_BALANCED': 'القيد المحاسبي "{entryNumber}" غير متوازن ولا يمكن ترحيله.',
  'JOURNAL_ENTRY.NOT_CANCELLABLE':
    'القيد المحاسبي "{entryNumber}" في حالة "{status}" — يمكن إلغاء المسودات فقط. القيد المرحّل حقيقة محاسبية نهائية؛ يجب عكسه بدلاً من إلغائه.',
  'JOURNAL_ENTRY.NOT_REVERSIBLE': 'القيد المحاسبي "{entryNumber}" في حالة "{status}" — يمكن عكس القيود المرحّلة فقط.',
  'JOURNAL_ENTRY.ALREADY_REVERSED': 'القيد "{entryNumber}" اتعكس قبل كده بالقيد "{reversalNumber}".',
  'FIXED_ASSET.DUPLICATE_CODE': 'يوجد أصل آخر بنفس الكود "{value}".',
  'FIXED_ASSET.AMOUNTS_EXCEED_COST': 'قيمة الخردة والإهلاك الافتتاحي مع بعض أكبر من تكلفة الأصل.',
  'FIXED_ASSET.ALREADY_DEPRECIATED': 'الأصل اتعمله إهلاك بالفعل، فمينفعش تعدّل التكلفة أو العمر أو تمسحه. استبعده بدل كده.',
  'FIXED_ASSET.ALREADY_DISPOSED': 'الأصل ده اتستبعد بالفعل.',
  'FIXED_ASSET.PROCEEDS_ACCOUNT_REQUIRED': 'اختار الحساب اللي استلمت فيه قيمة البيع.',
  'BANK_STATEMENT.LINE_MISMATCH': 'سطر القيد ده مش حركة مرحّلة على حساب البنك ده.',
  'BANK_STATEMENT.ALREADY_MATCHED': 'السطر ده متطابق بالفعل — فك المطابقة الأول.',
  'CHEQUE.DETAILS_REQUIRED': 'الدفع بشيك محتاج رقم الشيك وتاريخ استحقاقه.',
  'CHEQUE.NOT_IN_HAND': 'الشيك "{number}" مش في الخزنة (حالته: {status}) — مينفعش يتحصّل أو يرتد أو يتظهّر.',
  'CHEQUE.ENDORSE_AMOUNT_MISMATCH': 'الشيك "{number}" بيتظهّر بقيمته كاملة — خلّي مبلغ السداد نفس قيمة الشيك.',
  'CHEQUE.NOT_OUTSTANDING': 'الشيك "{number}" مش تحت الدفع (اتصرف أو السداد مش مترحّل).',
  'CUSTOMER_REFUND.NOT_FOUND': 'لم يتم العثور على سند رد المبلغ المطلوب.',
  'POS_HELD_CART.NOT_FOUND': 'الفاتورة المعلّقة دي اتفتحت أو اتلغت من جهاز تاني.',
  'CUSTOMER_REFUND.AMOUNT_NOT_POSITIVE': 'مبلغ الرد لازم يكون أكبر من صفر.',
  'CUSTOMER_REFUND.CREDIT_NOTE_MISMATCH': 'الإشعار الدائن ده لعميل تاني.',
  'CUSTOMER_REFUND.EXCEEDS_CREDIT': 'رصيد العميل الدائن {available} {currency} بس — مينفعش ترد {amount}.',
  'CUSTOMER_REFUND.TREASURY_REQUIRED': 'اختار الخزينة أو البنك اللي هيترد منه المبلغ.',
  'CUSTOMER_REFUND.ALREADY_CANCELLED': 'سند الرد ده ملغي بالفعل.',
  'CUSTOMER_REFUND.SESSION_CLOSED': 'سند الرد ده تبع وردية اتقفلت، ومينفعش يتلغي.',
  'POS_APPROVAL.REQUIRED': 'العملية دي محتاجة موافقة المشرف (PIN).',
  'POS_APPROVAL.INVALID_PIN': 'الرقم السري للمشرف غلط.',
  'POS_APPROVAL.LOCKED': 'محاولات غلط كتير — جرّب تاني بعد 5 دقايق.',
  'POS_APPROVAL.PIN_FORMAT': 'الرقم السري من 4 لـ 6 أرقام.',
  'POS_APPROVAL.PIN_TAKEN': 'الرقم السري ده مستخدم لمشرف تاني — اختار رقم مختلف.',
  'POS_RETURN.NOT_DELIVERED': 'البيعة دي متسلّمتش، فمفيش حاجة ترجع.',
  'TREASURY_VOUCHER.POS_SESSION_CLOSED': 'الحركة دي تبع وردية اتقفلت، ومينفعش تتلغي.',
  'TREASURY_VOUCHER.POS_NO_DRAWER': 'الوردية دي مالهاش خزينة (درج).',
  'TREASURY_VOUCHER.POS_FIELD_REQUIRED': 'كمّل بيانات الحركة (البند أو الخزينة).',
  'DOCUMENT.STATUS_CHANGED': 'المستند ده اتغيّرت حالته من مستخدم تاني في نفس اللحظة — حدّث الصفحة وشوف حالته الحالية.',
  'JOURNAL_ENTRY.APPROVAL_REQUIRED': 'القيد "{entryNumber}" محتاج اعتماد من محاسب عنده صلاحية الاعتماد.',
  'JOURNAL_ENTRY.AUTO_READ_ONLY': 'القيد "{entryNumber}" اتعمل تلقائيًا من مستند، فمينفعش يتعدّل أو يتلغي أو يتمسح أو يتعكس بإيدك. صلّح المستند نفسه. (UPDATE of the existing text: reverse() now throws this code too)',
  'JOURNAL_ENTRY.NOT_DELETABLE': 'القيد المحاسبي "{entryNumber}" في حالة "{status}" ولا يمكن حذفه.',
  'JOURNAL_ENTRY.AUTO_ALREADY_PROCESSED':
    'القيد المحاسبي "{entryNumber}" (المُنشأ تلقائيًا لـ {sourceReferenceType} "{sourceReferenceId}") في حالة "{status}" — لا يمكن ترحيله تلقائيًا مرة أخرى.',
  'EXCHANGE_RATE.NOT_FOUND': 'سعر الصرف غير موجود.',
  'EXCHANGE_RATE.INVALID_CURRENCY_CODE': 'يجب أن يتكون رمز العملة من ثلاثة أحرف إنجليزية كبيرة وفق معيار ISO 4217.',
  'EXCHANGE_RATE.SAME_CURRENCY': 'لا يمكن أن يكون لعملة سعر صرف مقابل نفسها.',
  'EXCHANGE_RATE.RATE_NOT_POSITIVE': 'يجب أن يكون سعر الصرف رقمًا موجبًا.',
  'EXCHANGE_RATE.DUPLICATE_FOR_DATE': 'يوجد بالفعل سعر صرف من {from} إلى {to} بتاريخ {date}.',
  'EXCHANGE_RATE.NOT_AVAILABLE': 'لا يوجد سعر صرف متاح لتحويل {from} إلى {to} بتاريخ {date}.',
  'EXCHANGE_RATE.MULTI_CURRENCY_DISABLED': 'تعدد العملات غير مفعّل لهذا المستأجر — يجب تفعيله من الإعدادات ← الموديولات أولًا.',

  // ---- Users & Permissions module ----
  'USER.DUPLICATE_EMAIL': 'يوجد مستخدم آخر بنفس البريد الإلكتروني "{value}" بالفعل.',
  'USER.PASSWORD_TOO_SHORT': 'يجب أن تتكون كلمة المرور من {minLength} أحرف على الأقل.',
  'USER.CANNOT_DEACTIVATE_SELF': 'لا يمكنك إلغاء تفعيل حسابك الخاص.',
  'USER.CURRENT_PASSWORD_INCORRECT': 'كلمة المرور الحالية غير صحيحة.',
  'USER.CANNOT_BE_OWN_MANAGER': 'لا يمكن أن يكون المستخدم مديرًا لنفسه.',
  'ROLE.DUPLICATE_NAME': 'يوجد دور آخر بنفس الاسم "{name}" بالفعل.',
  'ROLE.CANNOT_DELETE_SYSTEM': '"{name}" دور نظامي ولا يمكن حذفه.',
  'USER.OWNER_ONLY': 'التعديل ده على حساب مالك (أو بيدّي دور المالك)، وده للمالك بس.',
  'USER.LAST_OWNER': 'لازم يفضل مالك واحد نشط على الأقل. ضيف مالك تاني الأول.',
  'USER.USE_CHANGE_PASSWORD': 'لتغيير كلمة مرورك استخدم صفحة حسابي (بتطلب كلمة المرور الحالية).',
  'ROLE.SYSTEM_LOCKED': 'دور "{name}" دور نظامي: اسمه ثابت وبياخد كل الصلاحيات دايمًا.',
  'ROLE.STILL_ASSIGNED': 'الدور "{name}" لا يزال مُسندًا إلى مستخدم واحد أو أكثر ولا يمكن حذفه.',
  'USER_BRANCH_ACCESS.INVALID_BRANCH_IDS': 'واحد أو أكثر من معرّفات الفروع غير موجود.',
  'APP_SETTING.UNKNOWN': 'إعداد غير معروف: {key}.',
  'APP_SETTING.INVALID': 'قيمة غير صالحة للإعداد {key}.',
  'SALES_LIMITS.REP_REQUIRED': 'لازم تختار مندوب قبل التأكيد (إعدادات المبيعات).',
  'SALES_LIMITS.DISCOUNT_ABOVE_LIMIT': 'الخصم {discount}% أكتر من الحد المسموح ({limit}%). محتاج صلاحية تجاوز قيود البيع.',
  'SALES_LIMITS.BELOW_COST': 'سعر "{product}" ({price} {currency}) أقل من التكلفة. الإعدادات بتمنع البيع بخسارة إلا بصلاحية تجاوز قيود البيع.',
  'SALES_LIMITS.BELOW_MIN_PRICE': 'سعر "{product}" ({price} {currency}) أقل من أقل سعر بيع ({floor} {currency}). محتاج صلاحية تجاوز قيود البيع.',
  'SALES_LIMITS.RETURN_WINDOW_PASSED': 'البضاعة اتسلمت من {age} يوم، والمرتجع مقبول خلال {days} يوم بس. محتاج صلاحية تجاوز قيود البيع.',
  'PURCHASE_LIMITS.APPROVAL_REQUIRED': 'أوامر الشراء من {amount} {currency} وأكتر محتاجة اعتماد. اطلب من مدير المشتريات يأكدها.',
  'PURCHASE_LIMITS.PRICE_ABOVE_LAST': 'سعر "{product}" ({price} {currency}) أعلى من آخر سعر شراء ({last} في {document}) بـ {percent}%. محتاج صلاحية اعتماد المشتريات.',
  'PURCHASE_LIMITS.SUPPLIER_INVOICE_NUMBER_REQUIRED': 'لازم تكتب رقم فاتورة المورد قبل الترحيل (إعدادات المشتريات).',
  'DOCUMENT_DATE.FUTURE': 'التاريخ {date} في المستقبل، والإعدادات مش بتسمح بتواريخ مستقبلية.',
  'DOCUMENT_DATE.TOO_OLD': 'التاريخ {date} أقدم من المسموح ({maxDays} يوم). محتاج صلاحية تسجيل مستندات بتاريخ قديم.',
  'AUTH.ACCOUNT_LOCKED': 'الحساب اتقفل مؤقتًا بعد محاولات دخول غلط كتير. جرّب تاني بعد {minutes} دقيقة، أو اطلب من المدير يفتحه.',
  'AUTH.INVALID_CREDENTIALS': 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  'AUTH.INVALID_MFA_SESSION': 'جلسة التحقق غير صالحة أو منتهية الصلاحية — يرجى تسجيل الدخول مرة أخرى.',
  'AUTH.INVALID_VERIFICATION_CODE': 'رمز التحقق غير صحيح.',
  'AUTH.INVALID_REFRESH_TOKEN': 'رمز تجديد الجلسة غير صالح أو منتهي الصلاحية.',
  'AUTH.INVALID_ACTION_TOKEN': 'الرمز غير صالح أو منتهي الصلاحية.',
  'TWO_FACTOR.ALREADY_ENABLED': 'التحقق بخطوتين مفعّل بالفعل لهذا الحساب.',
  'TWO_FACTOR.SETUP_NOT_IN_PROGRESS': 'لا يوجد إعداد جارٍ للتحقق بخطوتين لهذا الحساب — يرجى بدء الإعداد أولاً.',

  // ---- generic fallbacks ----
  'VALIDATION.INVALID_INPUT': 'البيانات المُدخلة غير صحيحة. يرجى مراجعة الحقول والمحاولة مرة أخرى.',
  'UNEXPECTED.INTERNAL_ERROR': 'حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى أو التواصل مع الدعم الفني.',
  // ---- warehouse transfers (migration 0083) ----
  'STOCK_TRANSFER.NO_LINES': 'التحويل لا يحتوي على أي أصناف.',
  'STOCK_TRANSFER.TOO_MANY_LINES': 'الحد الأقصى {max} سطر في التحويل الواحد.',
  'STOCK_TRANSFER.INSUFFICIENT_STOCK': 'لا يوجد رصيد كافٍ في مخزن الصرف — {details}.',
  'STOCK_TRANSFER.WRONG_STATUS': 'لا يمكن تنفيذ هذا الإجراء على التحويل {number} في حالته الحالية.',
  'STOCK_TRANSFER.LOCATION_NOT_IN_WAREHOUSE': 'الموقع المختار لا يتبع هذا المخزن.',
  'STOCK_TRANSFER.WAREHOUSE_INACTIVE': 'المخزن "{name}" غير نشط.',
  'STOCK_TRANSFER.RECEIVED_QUANTITY_INVALID': 'الكمية المستلمة يجب أن تكون بين صفر والكمية المصروفة ({dispatched}).',
  'STOCK_TRANSFER.NOT_DISPATCHED': 'لم يتم صرف هذا التحويل بعد.',
  // ---- item images (migration 0085) ----
  'PRODUCT_IMAGE.TYPE_NOT_ALLOWED': 'نوع الصورة غير مدعوم — استخدم JPG أو PNG أو WebP.',
  'PRODUCT_IMAGE.TOO_LARGE': 'حجم الصورة أكبر من {maxMb} ميجابايت.',
  'PRODUCT_IMAGE.TOO_MANY': 'الحد الأقصى {max} صورة للصنف الواحد.',
  // ---- stock adjustments (migration 0084) ----
  'STOCK_ADJUSTMENT.NO_LINES': 'التسوية لا تحتوي على أي أصناف.',
  'STOCK_ADJUSTMENT.TOO_MANY_LINES': 'الحد الأقصى {max} سطر في التسوية الواحدة.',
  'STOCK_ADJUSTMENT.NOT_DRAFT': 'التسوية {number} لم تعد مسودة، ولا يمكن تعديلها.',
  'STOCK_ADJUSTMENT.REASON_DIRECTION': 'السبب "{name}" لا يصلح لهذا النوع من التسوية (إضافة/صرف).',
  'STOCK_ADJUSTMENT.REASON_INACTIVE': 'السبب "{name}" غير نشط.',
  'STOCK_ADJUSTMENT.REASON_DUPLICATE': 'يوجد سبب تسوية بنفس الاسم "{name}".',
  // ---- inventory journal entries (migration 0084) ----
  'DESKTOP.SETUP_NOT_AVAILABLE': 'الإعداد الأولي متاح في نسخة سطح المكتب فقط.',
  'DESKTOP.ALREADY_SET_UP': 'تم إعداد البرنامج بالفعل — سجّل الدخول بحساب المدير.',
  'PAYMENT.TREASURY_UNUSABLE': 'الخزينة المختارة غير موجودة أو موقوفة.',
  'PAYMENT.TREASURY_CURRENCY': 'الخزينة "{name}" بعملة {treasuryCurrency} والمستند بعملة {currency}.',
  'TREASURY.NOT_FOUND': 'لم يتم العثور على الخزينة المطلوبة.',
  'TREASURY.DUPLICATE_CODE': 'يوجد خزينة أخرى بنفس الكود "{value}".',
  'TREASURY.CHART_ACCOUNT_ALREADY_LINKED': 'الحساب المختار مربوط بخزينة أخرى — كل حساب يربط بخزينة واحدة فقط.',
  'TREASURY.INACTIVE': 'الخزينة "{name}" موقوفة.',
  'TREASURY.INSUFFICIENT_BALANCE': 'رصيد "{name}" لا يكفي: المتاح {balance} {currency} والمطلوب {amount} {currency}.',
  'TREASURY.CUSTODY_UNSETTLED': 'عهدة "{name}" لسه فيها {balance} {currency} مش متسوية — سوّي العهدة الأول (مصروفات أو رد الباقي) قبل صرف عهدة جديدة، أو فعّل "عهدة مستديمة".',
  'TREASURY.CUSTODY_LIMIT_EXCEEDED': 'المبلغ ده هيعدّي الحد الأقصى لعهدة "{name}" ({limit} {currency}).',
  'TREASURY.CUSTODY_EMPLOYEE_REQUIRED': 'العهدة لازم تكون باسم موظف.',
  'TREASURY.CUSTODY_ACCOUNT_SHARED': 'حساب العهدة لازم يكون حساب مستقل (زي "عهد الموظفين")، مش حساب مربوط في إعدادات المحاسبة زي السلف أو حساب خزينة تانية.',
  'TREASURY.CUSTODY_ACCOUNT_REQUIRED': 'العهدة محتاجة حساب في دليل الحسابات (زي "عهد الموظفين") طالما المحاسبة شغالة.',
  'TREASURY.IN_USE': 'لا يمكن حذف الخزينة "{name}" لأن عليها حركات — أوقفها بدلًا من الحذف.',
  'TREASURY_CATEGORY.NOT_FOUND': 'لم يتم العثور على البند المطلوب.',
  'TREASURY_CATEGORY.DUPLICATE_NAME': 'يوجد بند آخر بنفس الاسم "{value}".',
  'TREASURY_CATEGORY.WRONG_KIND': 'البند "{name}" لا يصلح لهذا النوع من السندات.',
  'TREASURY_CATEGORY.IN_USE': 'لا يمكن حذف البند "{name}" لأنه مستخدم في سندات — أوقفه بدلًا من الحذف.',
  'TREASURY_VOUCHER.NOT_FOUND': 'لم يتم العثور على السند المطلوب.',
  'TREASURY_VOUCHER.TRANSFER_SAME_TREASURY': 'لا يمكن التحويل من الخزينة إلى نفسها.',
  'TREASURY_VOUCHER.TRANSFER_CURRENCY': 'التحويل بين خزينتين بعملتين مختلفتين غير مدعوم ({from} → {to}).',
  'TREASURY_VOUCHER.ALREADY_CANCELLED': 'السند ملغى بالفعل.',
  'ACCOUNTING_SETTINGS.MAPPING_MISSING': 'لم يتم تحديد "{account}" في إعدادات المحاسبة — حدده من المحاسبة › الإعدادات ثم أعد المحاولة.',
  'ACCOUNTING_SETTINGS.ACCOUNT_NOT_POSTABLE': 'الحساب "{name}" غير نشط أو حساب رئيسي، ولا يقبل قيودًا.',

  'ACCOUNTING_PERIOD.HAS_PENDING': 'مينفعش تقفل فترة "{name}" دلوقتي: فيها {drafts} قيد مسودة، و{pending} حركة لسه مستنية تتسجل، و{failed} حركة فشل تسجيلها في الحسابات.',
  'FISCAL_YEAR.HAS_PENDING': 'مينفعش تقفل السنة المالية "{name}": فيها {drafts} قيد مسودة و{failed} حركة فشل تسجيلها في الحسابات. رحّل المسودات وصلّح الحركات الفاشلة الأول.',
  'CHART_OF_ACCOUNT.COST_OF_SALES_NOT_EXPENSE': 'حسابات المصروفات بس هي اللي ينفع تتعلّم إنها تكلفة مبيعات.',
  'JOURNAL_ENTRY.BULK_POST_FAILED': 'حصلت مشكلة غير متوقعة أثناء ترحيل القيد "{entryNumber}". جرّب تاني.',
  'AMORTISATION_SCHEDULE.NOT_FOUND': 'لم يتم العثور على الجدولة المطلوبة.',
  'AMORTISATION_SCHEDULE.NOT_DRAFT': 'الجدولة "{name}" اتفعّلت أو اتقفلت، فمينفعش تتعدّل أو تتمسح.',
  'AMORTISATION_SCHEDULE.NOT_ACTIVE': 'الجدولة "{name}" مش شغالة، فمينفعش تتلغي.',
  'AMORTISATION_SCHEDULE.SAME_ACCOUNTS': 'حساب الميزانية وحساب الأرباح والخسائر لازم يكونوا مختلفين.',
  'AMORTISATION_SCHEDULE.AMOUNT_TOO_SMALL': 'المبلغ أصغر من إنه يتقسم على {months} شهر.',
  'AMORTISATION_SCHEDULE.PREPAID_ACCOUNT_INVALID': 'الحساب "{account}" مينفعش يكون حساب مصروف مقدم — لازم يكون حساب أصول فرعي وشغال.',
  'AMORTISATION_SCHEDULE.DEFERRED_ACCOUNT_INVALID': 'الحساب "{account}" مينفعش يكون حساب إيراد مؤجل — لازم يكون حساب التزامات فرعي وشغال.',
  'AMORTISATION_SCHEDULE.EXPENSE_ACCOUNT_INVALID': 'الحساب "{account}" مينفعش يكون حساب المصروف — لازم يكون حساب مصروفات فرعي وشغال.',
  'AMORTISATION_SCHEDULE.REVENUE_ACCOUNT_INVALID': 'الحساب "{account}" مينفعش يكون حساب الإيراد — لازم يكون حساب إيرادات فرعي وشغال.',
  'ACCOUNTING_SETTINGS.ACCOUNT_WRONG_TYPE': 'الحساب "{name}" نوعه مش مناسب للاستخدام ده.',
  'BANK_STATEMENT.AMOUNT_MISMATCH': 'مبلغ سطر كشف البنك ({statement}) مش زي مبلغ القيد ({book}).',
  'BANK_STATEMENT.DIRECTION_MISMATCH': 'اتجاه سطر كشف البنك (إيداع أو سحب) مش زي اتجاه القيد.',
  'CHART_OF_ACCOUNT.IN_USE_BY_MAPPING': 'الحساب {code} — {name} مستخدم في: {usage}. غيّر الربط ده الأول قبل ما توقف الحساب أو تمسحه.',
  'CUSTOMER_GROUP.IN_USE': 'المجموعة دي عليها عملاء، مينفعش تتمسح. وقّفها بدل ما تمسحها.',
  'FEATURE_TOGGLES.CONFIRMATION_REQUIRED': 'قفل الموديول ده محتاج تأكيد: المستندات اللي هتتسجل وهو مقفول مش هيتعمل لها قيود.',
  'FEATURE_TOGGLES.PENDING_POSTINGS': 'مينفعش تقفل الموديول دلوقتي: فيه {count} حركة لسه مستنية تتسجل في الحسابات. استنى لما تخلص أو صلّح الحركات الفاشلة.',
  'TREASURY_CATEGORY.ACCOUNT_REQUIRED': 'البند "{name}" لازم يتربط بحساب في شجرة الحسابات.',
  'PAYMENT.SETTLEMENT_DISCOUNT_INVALID': 'خصم تعجيل الدفع لازم يكون بين صفر والمبلغ اللي اتسوّى على الفاتورة.',
  'ATTACHMENT.FILE_TOO_LARGE': 'الملف أكبر من الحجم المسموح.',
  'ATTACHMENT.MIME_TYPE_NOT_ALLOWED': 'نوع الملف ده مش مسموح.',
  'PRICE_LIST.DUPLICATE_CATEGORY': 'الفئة دي متكررة في قايمة الأسعار.',
  'PRODUCT_IMPORT.EMPTY': 'الملف فاضي، مفيش أصناف.',
  'PRODUCT_IMPORT.OPENING_WAREHOUSE_REQUIRED': 'لازم تختار المخزن عشان تسجّل رصيد أول المدة.',
  'PRODUCT_IMPORT.OPTION_NAME_REQUIRED': 'لازم تكتب اسم الخاصية (زي المقاس أو اللون).',
  'PRODUCT_IMPORT.TOO_MANY_ROWS': 'الملف فيه صفوف أكتر من الحد المسموح ({max}).',
  // Migration 0141: voiding a posted receipt / supplier payment.
  'PAYMENT.NOT_VOIDABLE': 'السند "{number}" حالته "{status}" — الإلغاء بقيد عكسي للسند المرحّل بس.',
  'PAYMENT.VOID_BEFORE_PAYMENT': 'تاريخ الإلغاء {date} قبل تاريخ السند {paymentDate}.',
  'PAYMENT.VOID_CHEQUE_NOT_IN_HAND': 'الشيك بتاع السند "{number}" مبقاش في الحافظة ({chequeStatus}) — ارتده أو ألغي سند الصرف اللي اتظهّر عليه الأول.',
  'PAYMENT.VOID_POS': 'السند "{number}" اتعمل من نقطة البيع — بيتسوّى مع تقفيل الوردية مش بالإلغاء.',
  'PAYMENT.VOID_CHANNEL_SETTLEMENT': 'السند "{number}" تابع لتسوية المنصة "{settlement}" المرحّلة.',
  'SUPPLIER_PAYMENT.NOT_VOIDABLE': 'السند "{number}" حالته "{status}" — الإلغاء بقيد عكسي للسند المرحّل بس.',
  'SUPPLIER_PAYMENT.VOID_BEFORE_PAYMENT': 'تاريخ الإلغاء {date} قبل تاريخ السند {paymentDate}.',
  'SUPPLIER_PAYMENT.VOID_CHEQUE_CLEARED': 'شيك السند "{number}" البنك صرفه خلاص — مينفعش يتلغي.',
  'JOURNAL_ENTRY.VOID_BEFORE_POSTING': 'قيد المستند {number} لسه ما اترحّلش — الإلغاء هيتسجل أول ما يترحّل.',
  // Migration 0142: financial credit notes.
  'FINANCIAL_CREDIT_NOTE.NOT_FOUND': 'الإشعار الدائن المطلوب مش موجود.',
  'FINANCIAL_CREDIT_NOTE.CURRENCY_MISMATCH': 'المبالغ لازم تكون بعملة {currency} (اتبعت {lineCurrency}).',
  'FINANCIAL_CREDIT_NOTE.TOTAL_NOT_POSITIVE': 'إجمالي الإشعار لازم يكون أكبر من صفر.',
  'FINANCIAL_CREDIT_NOTE.NOT_POSTABLE': 'الإشعار "{number}" حالته "{status}" — الترحيل للمسودة بس.',
  'FINANCIAL_CREDIT_NOTE.NOT_ALLOCATABLE': 'الإشعار "{number}" حالته "{status}" — التخصيص للإشعار المرحّل بس.',
  'FINANCIAL_CREDIT_NOTE.ALLOCATION_EXCEEDS_AVAILABLE': 'التخصيص ({requested}) أكبر من المتبقي على الإشعار ({available}).',
  'FINANCIAL_CREDIT_NOTE.ALLOCATION_EXCEEDS_OUTSTANDING': 'المتبقي على الفاتورة {invoice} هو {outstanding} بس (المطلوب {requested}).',
  'FINANCIAL_CREDIT_NOTE.NOT_VOIDABLE': 'الإشعار "{number}" حالته "{status}" — الإلغاء بقيد عكسي للإشعار المرحّل بس.',
  'FINANCIAL_CREDIT_NOTE.VOID_BEFORE_NOTE': 'تاريخ الإلغاء {date} قبل تاريخ الإشعار {noteDate}.',
  'FINANCIAL_CREDIT_NOTE.NOT_CANCELLABLE': 'الإشعار "{number}" حالته "{status}" — الإلغاء للمسودة بس، والمرحّل يتلغي بقيد عكسي.',
  'FINANCIAL_CREDIT_NOTE.NOT_DELETABLE': 'الإشعار "{number}" حالته "{status}" ومينفعش يتمسح.',
  'FINANCIAL_CREDIT_NOTE.INVOICE_NOT_POSTED': 'الفاتورة {invoice} مش مرحّلة.',
  'FINANCIAL_CREDIT_NOTE.INVOICE_CUSTOMER_MISMATCH': 'الفاتورة {invoice} لعميل تاني.',
};

/** Fallback text for a `code` with no catalog entry — see file header. */
const FALLBACK_MESSAGE = AR_MESSAGES['UNEXPECTED.INTERNAL_ERROR'];

export function formatArMessage(code: string, params: Record<string, string | number> = {}): string {
  const template = AR_MESSAGES[code] ?? FALLBACK_MESSAGE;
  return template.replace(/\{(\w+)\}/g, (_match, key: string) =>
    key in params ? String(params[key]) : `{${key}}`,
  );
}
