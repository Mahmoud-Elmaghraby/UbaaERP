import { Module } from '@nestjs/common';
import { AccountService } from './application/account.service';
import { AppAccountController } from './presentation/account.controller';

/** The customer's account read from the source: balance / credit, statement, open invoices (plan §5 screen 6). */
@Module({ controllers: [AppAccountController], providers: [AccountService] })
export class AccountModule {}
