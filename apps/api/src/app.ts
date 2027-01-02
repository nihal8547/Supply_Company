import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { json, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { BankingController, Cheques, ChequesController } from './accounts/banking.js';
import { AccountsController, CollectionsController, ExpensesController, JournalsController } from './accounts/books.controller.js';
import { DayClosingController, PeriodsController } from './accounts/closing.controller.js';
import { Credits } from './accounts/credits.js';
import { MoneyControllers } from './accounts/money.controller.js';
import { Payments } from './accounts/payments.js';
import { SalesPerformanceController } from './accounts/performance.controller.js';
import { AgeingReportsController, FinancialReportsController, InventoryReportsController, SalesReportsController } from './accounts/reports.controller.js';
import { AgentActivityController, AgentsController } from './ai/agents.controller.js';
import { AiSettings } from './ai/setup.js';
import { KnowledgeController } from './knowledge/knowledge.controller.js';
import { Knowledge } from './knowledge/knowledge.js';
import { PlatformAiController } from './platform/ai.controller.js';
import { AskController, signedIn } from './ai/ask.controller.js';
import { ChatAgent } from './ai/chats.js';
import { DailyAgents } from './ai/daily.js';
import { Engine } from './ai/engine.js';
import { Guard } from './ai/guard.js';
import { Inside } from './ai/inside.js';
import { ApprovalsController } from './approvals/approvals.controller.js';
import { ResetController } from './auth/reset.js';
import { AuthController } from './auth/auth.controller.js';
import { Public } from './auth/context.js';
import { AccessGuard } from './auth/guard.js';
import { SessionService } from './auth/sessions.js';
import { CustomersController } from './crm/customers.controller.js';
import { ViewsController } from './settings/views.controller.js';
import { PortalController, PortalLinksController } from './crm/portal.controller.js';
import { WaysInController, WebFormController } from './crm/web-form.controller.js';
import { DashboardController, EnquiriesController, FollowUpsController, TasksController } from './crm/crm.controller.js';
import { VanLoadsController } from './fleet/loading.controller.js';
import { RoutesController } from './fleet/routes.controller.js';
import { VanSettlementsController } from './fleet/settlements.controller.js';
import { LiveTrackingController, TripsController } from './fleet/trips.controller.js';
import { VanReportsController } from './fleet/van-reports.controller.js';
import { VanSalesController } from './fleet/van-sales.controller.js';
import { VanSales } from './fleet/van-sales.js';
import { DriversController, VehicleExpensesController, VehiclesController } from './fleet/vehicles.controller.js';
import { PaymentClaimsController } from './messaging/claims.controller.js';
import { Gateway } from './messaging/gateway.js';
import { HookController, hookKey } from './messaging/hook.controller.js';
import { Inbound } from './messaging/inbound.js';
import { InboxController } from './messaging/inbox.controller.js';
import { Messages } from './messaging/messages.js';
import { MyWhatsAppController } from './messaging/my-whatsapp.controller.js';
import { Numbers } from './messaging/numbers.js';
import { RecurringControllers } from './messaging/recurring.controller.js';
import { AutomationRulesController, DailyReportController, NotificationsController } from './messaging/rules.controller.js';
import { MessageLogController, SendController } from './messaging/send.controller.js';
import { WhatsAppController } from './messaging/whatsapp.controller.js';
import { Worker } from './messaging/worker.js';
import { ItemsController, PriceListsController } from './items/items.controller.js';
import { ImportsController } from './items/imports.controller.js';
import { SalesDocuments } from './sales/documents.js';
import { SalesControllers } from './sales/sales.controller.js';
import { DeliveryNotesController } from './sales/deliveries.controller.js';
import { DeliveryNotes } from './sales/deliveries.js';
import { StoreOrders, StoreOrdersController } from './sales/store-orders.js';
import { TakeOrders, TakeOrdersController } from './sales/take-orders.js';
import { StockControllers } from './inventory/stock.controller.js';
import { Bills } from './purchases/bills.js';
import { PurchaseOrders } from './purchases/orders.js';
import { PurchaseControllers } from './purchases/purchases.controller.js';
import { GoodsReceipts } from './purchases/receipts.js';
import { SuppliersController } from './purchases/suppliers.controller.js';
import { ExportsController } from './settings/exports.controller.js';
import { TrashController } from './settings/trash.controller.js';
import { ErrorFilter } from './common/http.js';
import { RateLimiter } from './common/rate-limit.js';
import { SafeSaves } from './common/saves.js';
import { config } from './config.js';
import { Db } from './db.js';
import { PlatformAdminController } from './platform/admin.controller.js';
import { PlatformController } from './platform/platform.controller.js';
import { CompanyController } from './settings/company.controller.js';
import { ModulesController } from './settings/modules.controller.js';
import { UsersController } from './settings/users.controller.js';

@Controller('health')
class HealthController {
  constructor(private readonly db: Db) {}
  @Public() @Get()
  async health() {
    await this.db.ping();
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, AuthController, ResetController, PlatformController, PlatformAdminController, PlatformAiController, CompanyController, ModulesController, UsersController, ApprovalsController,
    ...MoneyControllers, BankingController, ChequesController, ExpensesController, JournalsController, AccountsController, CollectionsController, PeriodsController, DayClosingController,
    FinancialReportsController, AgeingReportsController, SalesReportsController, SalesPerformanceController, InventoryReportsController,
    VehiclesController, DriversController, VehicleExpensesController, RoutesController, TripsController, LiveTrackingController, VanLoadsController, VanSalesController, VanSettlementsController, VanReportsController,
    ViewsController, WaysInController, PortalController, PortalLinksController, WebFormController, WhatsAppController, MyWhatsAppController, SendController, MessageLogController, InboxController, AutomationRulesController, DailyReportController, NotificationsController, PaymentClaimsController, HookController, ...RecurringControllers,
    CustomersController, EnquiriesController, FollowUpsController, TasksController, DashboardController, ItemsController, PriceListsController, ImportsController, ...SalesControllers, DeliveryNotesController, TakeOrdersController, StoreOrdersController, SuppliersController, ...PurchaseControllers, ...StockControllers, TrashController, ExportsController, AskController, KnowledgeController, AgentsController, AgentActivityController],
  providers: [Db, Payments, Credits, Cheques, PurchaseOrders, GoodsReceipts, Bills, SalesDocuments, DeliveryNotes, TakeOrders, StoreOrders, VanSales, Gateway, Numbers, Messages, Inbound, Inside, AiSettings, Guard, Engine, Knowledge, ChatAgent, DailyAgents, Worker, SessionService, RateLimiter, { provide: APP_GUARD, useClass: AccessGuard }, { provide: APP_INTERCEPTOR, useClass: SafeSaves }, { provide: APP_FILTER, useClass: ErrorFilter }],
})
export class AppModule {}

export async function createApp(options: { quiet?: boolean } = {}) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: options.quiet ? ['error', 'fatal'] : undefined });
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.setGlobalPrefix('api/v1');
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
  app.use((_: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // Spreadsheet imports, bank statements, receipts, and deliveries with a signature and a photo, are the only large requests.
  app.use('/api/v1/imports', json({ limit: '3mb' }));
  app.use('/api/v1/delivery-notes', json({ limit: '1mb' }));
  app.use('/api/v1/expenses', json({ limit: '1mb' }));
  app.use('/api/v1/banking', json({ limit: '1mb' }));
  app.use('/api/v1/sales-orders/:id/files', signedIn, json({ limit: '7mb' })); // the customer's own order as a PDF
  // Documents for the AI. Reading needs no large body, and the AI itself reads without a sign-in of its own (see ai/inside.ts).
  const document = json({ limit: '7mb' });
  app.use('/api/v1/knowledge', (req: Request, res: Response, next: NextFunction) => (req.method === 'GET' ? next() : signedIn(req, res, (e?: unknown) => (e ? next(e) : document(req, res, next)))));
  app.use('/api/v1/ai', signedIn, json({ limit: '7mb' }));
  app.use('/api/v1/hooks/email', hookKey, json({ limit: '30mb' })); // with the files of the email
  app.use('/api/v1/hooks', hookKey, json({ limit: '2mb' }));
  app.useBodyParser('json', { limit: '200kb' });
  app.use(cookieParser());
  app.enableShutdownHooks();
  // Slow or idle connections are dropped, so a few clients cannot hold the server.
  const server = app.getHttpServer();
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return app;
}
