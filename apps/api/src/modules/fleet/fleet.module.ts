import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { VehiclesController } from './presentation/vehicles.controller';
import { VehicleDocumentsController } from './presentation/vehicle-documents.controller';
import { VehicleServicePlansController, VehicleServicesController, VehicleServiceTypesController } from './presentation/vehicle-maintenance.controller';
import { VehiclesService } from './application/vehicles.service';
import { VehicleDocumentsService } from './application/vehicle-documents.service';
import { VehicleMaintenanceService } from './application/vehicle-maintenance.service';
import { FleetAlertsService } from './application/fleet-alerts.service';
import { FleetMoneyService } from './application/fleet-money.service';
import { VehicleFuelService } from './application/vehicle-fuel.service';
import { StationBillsService } from './application/station-bills.service';
import { FleetTreasuryMovements } from './infrastructure/fleet-treasury-movements';
import { FleetSettingsController, FleetStationBillsController, VehicleFuelLogsController } from './presentation/fleet-costs.controller';
import { FleetCostReportController, VehicleRentChargesController, VehicleRentContractsController } from './presentation/fleet-rent.controller';
import { VehicleRentService } from './application/vehicle-rent.service';
import { VehicleCostReportService } from './application/vehicle-cost-report.service';
import { FleetSchedulerService } from './infrastructure/fleet-scheduler.service';
import { VehicleTripsController } from './presentation/vehicle-trips.controller';
import { VehicleTripsService } from './application/vehicle-trips.service';
import { FleetPrintRegistration } from './infrastructure/fleet-print.registration';

/**
 * Light fleet (الأسطول, migration 0160 — owner's design 2026-11-30). Part 1: the vehicle file (own cost centre,
 * optional fixed asset and van warehouse links), drivers, renewals, odometer, maintenance plans and log, alerts.
 * Every endpoint is behind the 'fleet' activity switch (PlanFeatureGuard). Part 2 (0161): the costs — the fuel
 * log, the station's bill, paying maintenance and renewals — as fleet documents with their own outbox events
 * ('fleet.cost.posted' / 'fleet.cost.voided') that Accounting listens to (never called directly), and a treasury
 * movement source so treasury balances include what fleet paid. Part 3a (0162): rented vehicles' rent contracts and
 * their monthly charges (made hourly by FleetSchedulerService, posted through the same events), cost per vehicle.
 * Part 3b (0163): trips — a movement log with optional delivery notes and a printed manifest (no cash).
 */
@Module({
  imports: [SettingsModule],
  controllers: [
    VehiclesController,
    VehicleDocumentsController,
    VehicleServiceTypesController,
    VehicleServicePlansController,
    VehicleServicesController,
    VehicleFuelLogsController,
    FleetStationBillsController,
    FleetSettingsController,
    VehicleRentContractsController,
    VehicleRentChargesController,
    FleetCostReportController,
    VehicleTripsController,
  ],
  providers: [
    VehiclesService,
    VehicleDocumentsService,
    VehicleMaintenanceService,
    FleetAlertsService,
    FleetMoneyService,
    VehicleFuelService,
    StationBillsService,
    FleetTreasuryMovements,
    VehicleRentService,
    VehicleCostReportService,
    FleetSchedulerService,
    VehicleTripsService,
    FleetPrintRegistration,
  ],
})
export class FleetModule {}
