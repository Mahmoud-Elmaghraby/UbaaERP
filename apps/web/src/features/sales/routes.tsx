import { lazy } from "react";
import { Navigate, Outlet, type RouteObject } from "react-router";

const PartyStatementPage = lazy(() =>
  import("../statements").then((m) => ({ default: m.PartyStatementPage })),
);
const PartyBalancesPage = lazy(() =>
  import("../statements").then((m) => ({ default: m.PartyBalancesPage })),
);

const ChannelsPage = lazy(() =>
  import("../sales-channels/channels-page").then((m) => ({
    default: m.ChannelsPage,
  })),
);
const SettlementsPage = lazy(() =>
  import("../sales-channels/settlements-page").then((m) => ({
    default: m.SettlementsPage,
  })),
);
const SettlementEditorPage = lazy(() =>
  import("../sales-channels/settlement-editor-page").then((m) => ({
    default: m.SettlementEditorPage,
  })),
);
const CustomerGroupsPage = lazy(() =>
  import("./components/customer-groups").then((m) => ({
    default: m.CustomerGroupsPage,
  })),
);
const PriceListsPage = lazy(() =>
  import("./components/price-lists").then((m) => ({
    default: m.PriceListsPage,
  })),
);
const PriceListEditorPage = lazy(() =>
  import("./components/price-lists").then((m) => ({
    default: m.PriceListEditorPage,
  })),
);
const CustomerImportPage = lazy(() =>
  import("./components/customers").then((m) => ({ default: m.CustomerImportPage })),
);
const CustomersPage = lazy(() =>
  import("./components/customers").then((m) => ({ default: m.CustomersPage })),
);
const QuotationsPage = lazy(() =>
  import("./components/quotations").then((m) => ({
    default: m.QuotationsPage,
  })),
);
const SalesOrdersPage = lazy(() =>
  import("./components/sales-orders").then((m) => ({
    default: m.SalesOrdersPage,
  })),
);
const DeliveriesPage = lazy(() =>
  import("./components/deliveries").then((m) => ({
    default: m.DeliveriesPage,
  })),
);
const SalesInvoicesPage = lazy(() =>
  import("./components/sales-invoices").then((m) => ({
    default: m.SalesInvoicesPage,
  })),
);
const SalesInvoiceCreatePage = lazy(() =>
  import("./components/sales-invoices").then((m) => ({
    default: m.SalesInvoiceCreatePage,
  })),
);
const SalesInvoiceDetailsPage = lazy(() =>
  import("./components/sales-invoices").then((m) => ({
    default: m.SalesInvoiceDetailsPage,
  })),
);
const PaymentsReceivedPage = lazy(() =>
  import("./components/payments-received").then((m) => ({
    default: m.PaymentsReceivedPage,
  })),
);
const SalesReturnsPage = lazy(() =>
  import("./components/sales-returns").then((m) => ({
    default: m.SalesReturnsPage,
  })),
);
const EtaCredentialsPage = lazy(() =>
  import("./components/eta-credentials").then((m) => ({
    default: m.EtaCredentialsPage,
  })),
);
const FinancialCreditNoteEditorPage = lazy(() =>
  import("./components/financial-credit-notes").then((m) => ({
    default: m.FinancialCreditNoteEditorPage,
  })),
);
const FinancialCreditNotePage = lazy(() =>
  import("./components/financial-credit-notes").then((m) => ({
    default: m.FinancialCreditNotePage,
  })),
);
const SalesCreditNotesPage = lazy(() =>
  import("./components/sales-credit-notes").then((m) => ({
    default: m.SalesCreditNotesPage,
  })),
);
const CustomerPage = lazy(() =>
  import("./components/customers").then((m) => ({ default: m.CustomerPage })),
);
const CustomerEditorPage = lazy(() =>
  import("./components/customers").then((m) => ({
    default: m.CustomerEditorPage,
  })),
);
const QuotationPage = lazy(() =>
  import("./components/quotations").then((m) => ({ default: m.QuotationPage })),
);
const QuotationEditorPage = lazy(() =>
  import("./components/quotations").then((m) => ({
    default: m.QuotationEditorPage,
  })),
);
const SalesOrderPage = lazy(() =>
  import("./components/sales-orders").then((m) => ({
    default: m.SalesOrderPage,
  })),
);
const SalesOrderEditorPage = lazy(() =>
  import("./components/sales-orders").then((m) => ({
    default: m.SalesOrderEditorPage,
  })),
);
const DeliveryCreatePage = lazy(() =>
  import("./components/deliveries").then((m) => ({
    default: m.DeliveryCreatePage,
  })),
);
const DeliveryDetailsPage = lazy(() =>
  import("./components/deliveries").then((m) => ({
    default: m.DeliveryDetailsPage,
  })),
);
const SalesReturnCreatePage = lazy(() =>
  import("./components/sales-returns").then((m) => ({
    default: m.SalesReturnCreatePage,
  })),
);
const SalesReturnDetailsPage = lazy(() =>
  import("./components/sales-returns").then((m) => ({
    default: m.SalesReturnDetailsPage,
  })),
);
const SalesCreditNoteDetailsPage = lazy(() =>
  import("./components/sales-credit-notes").then((m) => ({
    default: m.SalesCreditNoteDetailsPage,
  })),
);
const PaymentReceivedEditorPage = lazy(() =>
  import("./components/payments-received").then((m) => ({
    default: m.PaymentReceivedEditorPage,
  })),
);
const PaymentReceivedPage = lazy(() =>
  import("./components/payments-received").then((m) => ({
    default: m.PaymentReceivedPage,
  })),
);
const SalesRepsPage = lazy(() =>
  import("./components/sales-reps").then((m) => ({ default: m.SalesRepsPage })),
);
const SalesAnalysisPage = lazy(() =>
  import("./components/sales-reps").then((m) => ({
    default: m.SalesAnalysisPage,
  })),
);
const CollectionsReportPage = lazy(() =>
  import("./components/sales-reps").then((m) => ({
    default: m.CollectionsReportPage,
  })),
);
const CommissionSheetsPage = lazy(() =>
  import("./components/sales-reps").then((m) => ({
    default: m.CommissionSheetsPage,
  })),
);
const CommissionSheetPage = lazy(() =>
  import("./components/sales-reps").then((m) => ({
    default: m.CommissionSheetPage,
  })),
);
const CommissionSetupPage = lazy(() =>
  import("./components/sales-reps").then((m) => ({
    default: m.CommissionSetupPage,
  })),
);
const InstallmentsDuePage = lazy(() =>
  import("./components/sales-invoices").then((m) => ({
    default: m.InstallmentsDuePage,
  })),
);
const PosPage = lazy(() =>
  import("./components/pos").then((m) => ({ default: m.PosPage })),
);

/**
 * Routes owned by the Sales module. Follows the same route-per-entity, lazy-loaded
 * structure as Inventory/Purchases (see purchases/routes.tsx) — router.tsx just spreads
 * this array, and AppShell's single <Suspense> around <Outlet /> covers these lazy
 * routes too.
 *
 * All 8 backend entities (Customers, Quotations, Sales Orders, Deliveries, Sales
 * Invoices, Payments Received, Sales Returns, Sales Credit Notes) plus the ETA
 * credentials settings screen (config storage only — the ETA submission engine itself
 * is out of scope, see that page's own doc comment). Sales Credit Notes is read-only —
 * always auto-generated by SalesReturnsService.confirm(), never created here — so its
 * page is a plain list/detail view with no create action.
 */
export const salesRoutes: RouteObject[] = [
  {
    path: "sales",
    // No UI of its own — groups the sub-section routes under '/sales'.
    element: <Outlet />,
    children: [
      { index: true, element: <Navigate to="customers" replace /> },
      { path: "customers", element: <CustomersPage /> },
      { path: "customers/new", element: <CustomerEditorPage /> },
      { path: "customers/import", element: <CustomerImportPage /> },
      { path: "customers/:id", element: <CustomerPage /> },
      { path: "customers/:id/edit", element: <CustomerEditorPage /> },
      { path: "channels", element: <ChannelsPage /> },
      { path: "price-lists", element: <PriceListsPage /> },
      { path: "customer-groups", element: <CustomerGroupsPage /> },
      { path: "price-lists/:id", element: <PriceListEditorPage /> },
      { path: "sales-reps", element: <SalesRepsPage /> },
      { path: "commissions", element: <CommissionSheetsPage /> },
      { path: "commissions/setup", element: <CommissionSetupPage /> },
      { path: "commissions/:id", element: <CommissionSheetPage /> },
      { path: "reports/analysis", element: <SalesAnalysisPage /> },
      { path: "reports/collections", element: <CollectionsReportPage /> },
      { path: "installments-due", element: <InstallmentsDuePage /> },
      { path: "settlements", element: <SettlementsPage /> },
      { path: "settlements/:id", element: <SettlementEditorPage /> },
      {
        path: "customers/:id/statement",
        element: <PartyStatementPage kind="customer" />,
      },
      { path: "receivables", element: <PartyBalancesPage kind="customer" /> },
      { path: "quotations", element: <QuotationsPage /> },
      { path: "quotations/new", element: <QuotationEditorPage /> },
      { path: "quotations/:id", element: <QuotationPage /> },
      { path: "quotations/:id/edit", element: <QuotationEditorPage /> },
      { path: "sales-orders", element: <SalesOrdersPage /> },
      { path: "sales-orders/new", element: <SalesOrderEditorPage /> },
      { path: "sales-orders/:id", element: <SalesOrderPage /> },
      { path: "sales-orders/:id/edit", element: <SalesOrderEditorPage /> },
      { path: "deliveries", element: <DeliveriesPage /> },
      { path: "deliveries/new", element: <DeliveryCreatePage /> },
      { path: "deliveries/:id", element: <DeliveryDetailsPage /> },
      { path: "sales-invoices", element: <SalesInvoicesPage /> },
      { path: "sales-invoices/new", element: <SalesInvoiceCreatePage /> },
      { path: "sales-invoices/:id", element: <SalesInvoiceDetailsPage /> },
      { path: "payments-received", element: <PaymentsReceivedPage /> },
      { path: "payments-received/new", element: <PaymentReceivedEditorPage /> },
      { path: "payments-received/:id", element: <PaymentReceivedPage /> },
      { path: "cheques", element: <Navigate to="/treasury/cheques" replace /> },
      { path: "sales-returns", element: <SalesReturnsPage /> },
      { path: "sales-returns/new", element: <SalesReturnCreatePage /> },
      { path: "sales-returns/:id", element: <SalesReturnDetailsPage /> },
      {
        path: "financial-credit-notes",
        element: <Navigate to="/sales/sales-credit-notes?status=financial" replace />,
      },
      { path: "financial-credit-notes/new", element: <FinancialCreditNoteEditorPage /> },
      { path: "financial-credit-notes/:id", element: <FinancialCreditNotePage /> },
      { path: "sales-credit-notes", element: <SalesCreditNotesPage /> },
      {
        path: "sales-credit-notes/:id",
        element: <SalesCreditNoteDetailsPage />,
      },
      { path: "eta-credentials", element: <EtaCredentialsPage /> },
    ],
  },
  // POS (Stage 4) is a standalone top-level screen, not a Sales sub-tab — a sibling
  // route here rather than a child of the 'sales' group above, per its own standalone
  // sidebar item (see nav-items.ts).
  { path: "pos", element: <PosPage /> },
];
