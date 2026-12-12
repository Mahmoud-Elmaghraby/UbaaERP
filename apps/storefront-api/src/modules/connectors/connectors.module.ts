import { Global, Module } from '@nestjs/common';
import { ConnectorRegistry } from './connector-registry';
import { PanelConnectorController } from './panel-connector.controller';

@Global()
@Module({ controllers: [PanelConnectorController], providers: [ConnectorRegistry], exports: [ConnectorRegistry] })
export class ConnectorsModule {}
