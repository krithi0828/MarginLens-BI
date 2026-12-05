import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  displayName: text('display_name'),
  photoUrl: text('photo_url'),
  role: text('role').notNull().default('owner'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const businesses = pgTable(
  'businesses',
  {
    id: serial('id').primaryKey(),
    ownerUid: text('owner_uid')
      .references(() => users.uid, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    category: text('category').notNull().default('Retail'),
    location: text('location').notNull().default('India'),
    currency: text('currency').notNull().default('INR'),
    salesChannels: jsonb('sales_channels').$type<string[]>().default(['Direct Web']),
    objectives: jsonb('objectives').$type<string[]>().default(['Maximize Profit']),
    pricingStrategy: text('pricing_strategy').notNull().default('maximize_profit'),
    minSellingPrice: doublePrecision('min_selling_price').notNull().default(1),
    maxSellingPrice: doublePrecision('max_selling_price').notNull().default(100000),
    targetProfitMargin: doublePrecision('target_profit_margin').notNull().default(20),
    maxDiscountPct: doublePrecision('max_discount_pct').notNull().default(30),
    minStockLevel: integer('min_stock_level').notNull().default(10),
    reorderThreshold: integer('reorder_threshold').notNull().default(25),
    defaultLeadTimeDays: integer('default_lead_time_days').notNull().default(7),
    safetyStockDays: integer('safety_stock_days').notNull().default(5),
    isDemo: boolean('is_demo').notNull().default(false),
    notificationPrefs: jsonb('notification_prefs')
      .$type<{
        emailEnabled: boolean;
        emailAddress: string;
        lowStock: boolean;
        lowMargin: boolean;
        demandShifts: boolean;
        competitorChanges: boolean;
        modelDrift: boolean;
      }>()
      .default({
        emailEnabled: false,
        emailAddress: '',
        lowStock: true,
        lowMargin: true,
        demandShifts: true,
        competitorChanges: true,
        modelDrift: true,
      }),
    externalWebhookUrl: text('external_webhook_url'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('businesses_owner_idx').on(table.ownerUid)],
);

export const datasets = pgTable(
  'datasets',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    uploadId: text('upload_id'),
    ingestionStatus: text('ingestion_status').notNull().default('ingested'), // 'staged' | 'validated' | 'ingesting' | 'ingested' | 'failed' | 'expired'
    name: text('name').notNull(),
    sourceType: text('source_type').notNull().default('user_upload'), // 'user_upload' | 'public_uci_retail_ii' | 'demo'
    fileName: text('file_name').notNull(),
    fileFormat: text('file_format').notNull(),
    rowCount: integer('row_count').notNull().default(0),
    validRowCount: integer('valid_row_count').notNull().default(0),
    compatibilityStatus: text('compatibility_status').notNull().default('partially_compatible'),
    supportedFeatures: jsonb('supported_features').$type<string[]>().default([]),
    detectedColumns: jsonb('detected_columns')
      .$type<Array<{ name: string; inferredType: string; sampleValues: string[]; missingCount: number }>>()
      .default([]),
    columnMapping: jsonb('column_mapping').$type<Record<string, string | null>>().default({}),
    qualityReport: jsonb('quality_report').$type<Record<string, unknown>>().default({}),
    preprocessingLog: jsonb('preprocessing_log').$type<string[]>().default([]),
    rawRowsSample: jsonb('raw_rows_sample').$type<Array<Record<string, unknown>>>().default([]),
    attribution: text('attribution'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('datasets_business_idx').on(table.businessId)],
);

export const datasetUploads = pgTable(
  'dataset_uploads',
  {
    id: serial('id').primaryKey(),
    uploadId: text('upload_id').notNull().unique(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    userUid: text('user_uid')
      .references(() => users.uid, { onDelete: 'cascade' })
      .notNull(),
    datasetId: integer('dataset_id')
      .references(() => datasets.id, { onDelete: 'cascade' })
      .notNull(),
    fileName: text('file_name').notNull(),
    fileFormat: text('file_format').notNull(),
    fileChecksum: text('file_checksum').notNull(),
    fileSizeBytes: integer('file_size_bytes').notNull().default(0),
    status: text('status').notNull().default('staged'), // 'staged' | 'validated' | 'ingesting' | 'ingested' | 'failed' | 'expired'
    totalRows: integer('total_rows').notNull().default(0),
    rawRows: jsonb('raw_rows').$type<Array<Record<string, unknown>>>().notNull().default([]),
    columnMapping: jsonb('column_mapping').$type<Record<string, string | null>>().notNull().default({}),
    qualityReport: jsonb('quality_report').$type<Record<string, unknown>>().notNull().default({}),
    errorMessage: text('error_message'),
    expiresAt: timestamp('expires_at').notNull(),
    ingestedAt: timestamp('ingested_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('dataset_uploads_business_idx').on(table.businessId),
    index('dataset_uploads_user_idx').on(table.userUid),
    index('dataset_uploads_checksum_idx').on(table.businessId, table.fileChecksum),
  ],
);

export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    datasetId: integer('dataset_id').references(() => datasets.id, { onDelete: 'set null' }),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull().default('General'),
    description: text('description').default(''),
    currentPrice: doublePrecision('current_price').notNull().default(0),
    procurementCost: doublePrecision('procurement_cost'),
    deliveryCost: doublePrecision('delivery_cost').notNull().default(0),
    marketingCost: doublePrecision('marketing_cost').notNull().default(0),
    warehousingCost: doublePrecision('warehousing_cost').notNull().default(0),
    platformCommissionPct: doublePrecision('platform_commission_pct').notNull().default(0),
    otherExpenses: doublePrecision('other_expenses').notNull().default(0),
    currentInventory: integer('current_inventory'),
    minStockLevel: integer('min_stock_level').notNull().default(10),
    leadTimeDays: integer('lead_time_days').notNull().default(7),
    safetyStock: integer('safety_stock').notNull().default(15),
    historicalUnitsSold: integer('historical_units_sold').notNull().default(0),
    dataOrigin: text('data_origin').notNull().default('user_entered'), // 'user_entered' | 'user_upload' | 'public_uci_retail_ii' | 'demo'
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('products_business_idx').on(table.businessId),
    index('products_sku_business_idx').on(table.businessId, table.sku),
  ],
);

export const customers = pgTable(
  'customers',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    externalCustomerId: text('external_customer_id').notNull(),
    name: text('name'),
    email: text('email'),
    country: text('country'),
    rfmRecencyDays: integer('rfm_recency_days'),
    rfmFrequency: integer('rfm_frequency'),
    rfmMonetary: doublePrecision('rfm_monetary'),
    segment: text('segment'),
    clusterIndex: integer('cluster_index'),
    lastPurchaseAt: timestamp('last_purchase_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('customers_business_idx').on(table.businessId)],
);

export const sales = pgTable(
  'sales',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    customerId: integer('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    datasetId: integer('dataset_id').references(() => datasets.id, { onDelete: 'set null' }),
    invoiceNo: text('invoice_no'),
    transactionDate: timestamp('transaction_date').notNull(),
    unitPrice: doublePrecision('unit_price').notNull(),
    quantity: integer('quantity').notNull(),
    totalRevenue: doublePrecision('total_revenue').notNull(),
    discountPct: doublePrecision('discount_pct').notNull().default(0),
    isPromotion: boolean('is_promotion').notNull().default(false),
    isReturn: boolean('is_return').notNull().default(false),
    channel: text('channel').notNull().default('Direct'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('sales_business_date_idx').on(table.businessId, table.transactionDate),
    index('sales_product_date_idx').on(table.productId, table.transactionDate),
  ],
);

export const expenses = pgTable(
  'expenses',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id').references(() => products.id, { onDelete: 'set null' }),
    category: text('category').notNull(),
    description: text('description').default(''),
    amount: doublePrecision('amount').notNull(),
    expenseDate: timestamp('expense_date').defaultNow().notNull(),
    isRecurring: boolean('is_recurring').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('expenses_business_idx').on(table.businessId)],
);

export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    movementType: text('movement_type').notNull(), // 'restock' | 'sale' | 'adjustment' | 'return'
    quantityDelta: integer('quantity_delta').notNull(),
    stockAfter: integer('stock_after').notNull(),
    notes: text('notes').default(''),
    occurredAt: timestamp('occurred_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('inv_movements_product_idx').on(table.productId)],
);

export const competitors = pgTable(
  'competitors',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    sourceType: text('source_type').notNull().default('manual'), // 'manual' | 'csv_import' | 'authorized_api'
    sourceUrl: text('source_url'),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('competitors_business_idx').on(table.businessId)],
);

export const competitorPrices = pgTable(
  'competitor_prices',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    competitorId: integer('competitor_id')
      .references(() => competitors.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    competitorPrice: doublePrecision('competitor_price').notNull(),
    currency: text('currency').notNull().default('INR'),
    sourceLabel: text('source_label').notNull().default('Manual entry'),
    observedAt: timestamp('observed_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('comp_prices_product_idx').on(table.productId)],
);

export const promotions = pgTable(
  'promotions',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    discountPct: doublePrecision('discount_pct').notNull(),
    expectedDemandLiftPct: doublePrecision('expected_demand_lift_pct'),
    expectedUnits: doublePrecision('expected_units'),
    expectedRevenue: doublePrecision('expected_revenue'),
    expectedContributionProfit: doublePrecision('expected_contribution_profit'),
    expectedMarginPct: doublePrecision('expected_margin_pct'),
    breakEvenUnits: doublePrecision('break_even_units'),
    status: text('status').notNull().default('simulated'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('promotions_business_idx').on(table.businessId)],
);

export const modelVersions = pgTable(
  'model_versions',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    datasetId: integer('dataset_id').references(() => datasets.id, { onDelete: 'set null' }),
    modelName: text('model_name').notNull(),
    algorithm: text('algorithm').notNull(),
    versionNumber: integer('version_number').notNull().default(1),
    status: text('status').notNull().default('candidate'), // 'active' | 'candidate' | 'archived' | 'failed'
    computeEngine: text('compute_engine').notNull().default('built_in_ts_ml'),
    trainingRecordCount: integer('training_record_count').notNull().default(0),
    featureColumns: jsonb('feature_columns').$type<string[]>().default([]),
    hyperparameters: jsonb('hyperparameters').$type<Record<string, unknown>>().default({}),
    modelArtifact: jsonb('model_artifact').$type<Record<string, unknown>>().default({}),
    isActive: boolean('is_active').notNull().default(false),
    driftStatus: text('drift_status').notNull().default('nominal'),
    driftScore: doublePrecision('drift_score'),
    limitations: text('limitations'),
    trainedAt: timestamp('trained_at').defaultNow().notNull(),
  },
  (table) => [index('model_versions_business_idx').on(table.businessId)],
);

export const modelEvaluations = pgTable(
  'model_evaluations',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    modelVersionId: integer('model_version_id')
      .references(() => modelVersions.id, { onDelete: 'cascade' })
      .notNull(),
    mae: doublePrecision('mae').notNull(),
    rmse: doublePrecision('rmse').notNull(),
    wape: doublePrecision('wape').notNull(),
    r2: doublePrecision('r2'),
    baselineMae: doublePrecision('baseline_mae').notNull(),
    baselineRmse: doublePrecision('baseline_rmse').notNull(),
    baselineWape: doublePrecision('baseline_wape').notNull(),
    improvementOverBaselinePct: doublePrecision('improvement_over_baseline_pct').notNull(),
    trainCount: integer('train_count').notNull(),
    valCount: integer('val_count').notNull(),
    testCount: integer('test_count').notNull(),
    validationMethod: text('validation_method').notNull().default('chronological_split'),
    passedCriteria: boolean('passed_criteria').notNull().default(false),
    details: jsonb('details').$type<Record<string, unknown>>().default({}),
    evaluatedAt: timestamp('evaluated_at').defaultNow().notNull(),
  },
  (table) => [index('model_evals_model_idx').on(table.modelVersionId)],
);

export const forecasts = pgTable(
  'forecasts',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id').references(() => products.id, { onDelete: 'cascade' }),
    modelVersionId: integer('model_version_id').references(() => modelVersions.id, { onDelete: 'set null' }),
    horizonType: text('horizon_type').notNull().default('daily'), // 'daily' | 'weekly' | 'monthly'
    horizonDays: integer('horizon_days').notNull().default(14),
    forecastPoints: jsonb('forecast_points')
      .$type<
        Array<{
          date: string;
          actual?: number | null;
          predicted: number;
          lowerBound?: number | null;
          upperBound?: number | null;
          isForecast: boolean;
        }>
      >()
      .default([]),
    totalPredictedDemand: doublePrecision('total_predicted_demand').notNull().default(0),
    expectedRevenue: doublePrecision('expected_revenue').notNull().default(0),
    confidenceLevel: text('confidence_level').notNull().default('90%'),
    computeEngine: text('compute_engine').notNull().default('built_in_ts_ml'),
    modelLabel: text('model_label'),
    limitations: text('limitations'),
    generatedAt: timestamp('generated_at').defaultNow().notNull(),
  },
  (table) => [index('forecasts_business_product_idx').on(table.businessId, table.productId)],
);

export const pricingRecommendations = pgTable(
  'pricing_recommendations',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    modelVersionId: integer('model_version_id').references(() => modelVersions.id, { onDelete: 'set null' }),
    objective: text('objective').notNull().default('maximize_profit'),
    currentPrice: doublePrecision('current_price').notNull(),
    recommendedPrice: doublePrecision('recommended_price'),
    expectedDemand: doublePrecision('expected_demand'),
    expectedRevenue: doublePrecision('expected_revenue'),
    expectedContributionProfit: doublePrecision('expected_contribution_profit'),
    expectedMarginPct: doublePrecision('expected_margin_pct'),
    priceElasticity: doublePrecision('price_elasticity'),
    elasticityStdError: doublePrecision('elasticity_std_error'),
    elasticityR2: doublePrecision('elasticity_r2'),
    elasticityReliable: boolean('elasticity_reliable').notNull().default(false),
    pricingMethod: text('pricing_method').notNull(),
    influencingFactors: jsonb('influencing_factors').$type<string[]>().default([]),
    constraintsApplied: jsonb('constraints_applied').$type<Record<string, unknown>>().default({}),
    explanation: text('explanation').notNull(),
    aiSummary: text('ai_summary'),
    dataLimitations: text('data_limitations'),
    uncertaintyRange: jsonb('uncertainty_range').$type<{ low: number; high: number } | null>(),
    approvalStatus: text('approval_status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected'
    approvedAt: timestamp('approved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('pricing_recs_business_product_idx').on(table.businessId, table.productId)],
);

export const simulationScenarios = pgTable(
  'simulation_scenarios',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    inputs: jsonb('inputs').$type<Record<string, unknown>>().default({}),
    currentMetrics: jsonb('current_metrics').$type<Record<string, unknown>>().default({}),
    proposedMetrics: jsonb('proposed_metrics').$type<Record<string, unknown>>().default({}),
    alternativeMetrics: jsonb('alternative_metrics').$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('simulations_business_idx').on(table.businessId)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id').references(() => products.id, { onDelete: 'set null' }),
    alertType: text('alert_type').notNull(),
    severity: text('severity').notNull().default('info'), // 'info' | 'warning' | 'critical'
    title: text('title').notNull(),
    message: text('message').notNull(),
    isRead: boolean('is_read').notNull().default(false),
    emailSent: boolean('email_sent').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('notifications_business_idx').on(table.businessId)],
);

export const businessReports = pgTable(
  'business_reports',
  {
    id: serial('id').primaryKey(),
    businessId: integer('business_id')
      .references(() => businesses.id, { onDelete: 'cascade' })
      .notNull(),
    userUid: text('user_uid')
      .references(() => users.uid, { onDelete: 'cascade' })
      .notNull(),
    reportType: text('report_type').notNull(), // 'executive_summary' | 'detailed_business' | 'ai_insights'
    periodType: text('period_type').notNull(), // '7d' | '30d' | '90d' | 'custom'
    periodStart: timestamp('period_start').notNull(),
    periodEnd: timestamp('period_end').notNull(),
    title: text('title').notNull(),
    recipientEmail: text('recipient_email').notNull(),
    reportSnapshot: jsonb('report_snapshot').$type<Record<string, unknown>>().default({}).notNull(),
    pdfBase64: text('pdf_base64').notNull(),
    pdfSha256: text('pdf_sha256').notNull(),
    pageCount: integer('page_count').notNull().default(1),
    emailStatus: text('email_status').notNull().default('not_sent'), // 'not_sent' | 'sending' | 'sent' | 'failed'
    emailSentAt: timestamp('email_sent_at'),
    emailMessageId: text('email_message_id'),
    emailError: text('email_error'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('business_reports_business_idx').on(table.businessId, table.createdAt),
    index('business_reports_user_idx').on(table.userUid),
  ],
);

// Relations
export const usersRelations = relations(users, ({ many }) => ({
  businesses: many(businesses),
}));

export const businessesRelations = relations(businesses, ({ one, many }) => ({
  owner: one(users, {
    fields: [businesses.ownerUid],
    references: [users.uid],
  }),
  products: many(products),
  datasets: many(datasets),
  sales: many(sales),
  customers: many(customers),
  expenses: many(expenses),
  competitors: many(competitors),
  modelVersions: many(modelVersions),
  notifications: many(notifications),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  business: one(businesses, {
    fields: [products.businessId],
    references: [businesses.id],
  }),
  sales: many(sales),
  forecasts: many(forecasts),
  pricingRecommendations: many(pricingRecommendations),
  competitorPrices: many(competitorPrices),
  inventoryMovements: many(inventoryMovements),
}));

export const modelVersionsRelations = relations(modelVersions, ({ many }) => ({
  evaluations: many(modelEvaluations),
  forecasts: many(forecasts),
}));
