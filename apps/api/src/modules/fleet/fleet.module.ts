import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { VehiclesController } from './presentation/vehicles.controller';
import { VehicleDocumentsController } from './presentation/vehicle-documents.controller';
import { VehicleServicePlansController, VehicleServicesController, VehicleServiceTypesController } from './presentation/vehicle-maintenance.controller';
import { VehiclesService } from './application/vehicles.service';
import { VehicleDocumentsService } from './application/vehicle-documents.service';
import { VehicleMaintenanceService } from './application/vehicle-maintenance.service';
import { FleetAlertsService } from './application/fleet-alerts.service';

/**
 * Light fleet (الأسطول, migration 0160 — owner's design 2026-11-30). Part 1: the vehicle file (own cost centre,
 * optional fixed asset and van warehouse links), drivers, renewals, odometer, maintenance plans and log, alerts.
 * Every endpoint is behind the 'fleet' activity switch (PlanFeatureGuard). Simple CRUD services — no money moves
 * in part 1; part 2 adds the costs (fuel, the station card, maintenance payments) as fleet documents with their
 * own outbox events that Accounting listens to (never called directly).
 */
@Module({
  imports: [SettingsModule],
  controllers: [VehiclesController, VehicleDocumentsController, VehicleServiceTypesController, VehicleServicePlansController, VehicleServicesController],
  providers: [VehiclesService, VehicleDocumentsService, VehicleMaintenanceService, FleetAlertsService],
})
export class FleetModule {}
