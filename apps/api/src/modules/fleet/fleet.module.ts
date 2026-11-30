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

/**
 * Light fleet (الأسطول, migration 0160 — owner's design 2026-11-30). Part 1: the vehicle file (own cost centre,
 * optional fixed asset and van warehouse links), drivers, renewals, odometer, maintenance plans and log, alerts.
 * Every endpoint is behind the 'fleet' activity switch (PlanFeatureGuard). Part 2 (0161): the costs — the fuel
 * log, the station's bill, paying maintenance and renewals — as fleet documents with their own outbox events
 * ('fleet.cost.posted' / 'fleet.cost.voided') that Accounting listens to (never called directly), and a treasury
 * movement source so treasury balances include what fleet paid.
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
  ],
})
export class FleetModule {}
