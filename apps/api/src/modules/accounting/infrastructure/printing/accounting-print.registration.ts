import { Injectable, type OnModuleInit } from '@nestjs/common';
import { PrintRegistry } from '../../../../shared/printing/print-registry';
import { JournalEntryPrintProvider } from './journal-entry.print-provider';

/** Registers Accounting's printable documents with the central print service. */
@Injectable()
export class AccountingPrintRegistration implements OnModuleInit {
  constructor(
    private readonly registry: PrintRegistry,
    private readonly journalEntry: JournalEntryPrintProvider,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.journalEntry);
  }
}
