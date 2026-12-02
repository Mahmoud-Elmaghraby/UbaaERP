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
const FuelPage = lazy(() =>
  import("./components").then((m) => ({ default: m.FuelPage })),
);
const StationBillsPage = lazy(() =>
  import("./components").then((m) => ({ default: m.StationBillsPage })),
);
const RentPage = lazy(() =>
  import("./components").then((m) => ({ default: m.RentPage })),
);
const VehicleCostsPage = lazy(() =>
  import("./components").then((m) => ({ default: m.VehicleCostsPage })),
);
const TripsPage = lazy(() =>
  import("./components").then((m) => ({ default: m.TripsPage })),
);

/** Light fleet (migrations 0160 / 0161): vehicles, renewals, maintenance, alerts, fuel, stations' bills. */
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
      { path: "fuel", element: <FuelPage /> },
      { path: "station-bills", element: <StationBillsPage /> },
      // Migration 0162: rent of rented vehicles, cost per vehicle.
      { path: "rent", element: <RentPage /> },
      { path: "costs", element: <VehicleCostsPage /> },
      // Migration 0163: trips.
      { path: "trips", element: <TripsPage /> },
    ],
  },
];
