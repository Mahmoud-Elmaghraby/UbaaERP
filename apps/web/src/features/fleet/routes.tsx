import { lazy } from "react";
import { Outlet, type RouteObject } from "react-router-dom";

const VehiclesPage = lazy(() =>
  import("./components").then((m) => ({ default: m.VehiclesPage })),
);
const VehiclePage = lazy(() =>
  import("./components").then((m) => ({ default: m.VehiclePage })),
);
const FleetAlertsPage = lazy(() =>
  import("./components").then((m) => ({ default: m.FleetAlertsPage })),
);
const VehicleDocumentsPage = lazy(() =>
  import("./components").then((m) => ({ default: m.VehicleDocumentsPage })),
);
const MaintenancePage = lazy(() =>
  import("./components").then((m) => ({ default: m.MaintenancePage })),
);
const ServiceTypesPage = lazy(() =>
  import("./components").then((m) => ({ default: m.ServiceTypesPage })),
);

/** Light fleet (migration 0160): vehicles, renewals, maintenance, alerts. */
export const fleetRoutes: RouteObject[] = [
  {
    path: "fleet",
    element: <Outlet />,
    children: [
      { index: true, element: <VehiclesPage /> },
      { path: "vehicles/:id", element: <VehiclePage /> },
      { path: "alerts", element: <FleetAlertsPage /> },
      { path: "documents", element: <VehicleDocumentsPage /> },
      { path: "maintenance", element: <MaintenancePage /> },
      { path: "service-types", element: <ServiceTypesPage /> },
    ],
  },
];
