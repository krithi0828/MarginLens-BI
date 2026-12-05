import crypto from 'crypto';
import dns from 'dns/promises';
import express, { Response } from 'express';
import multer from 'multer';
import net from 'net';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  businesses,
  businessReports,
  competitorPrices,
  competitors,
  customers,
  datasets,
  datasetUploads,
  expenses,
  forecasts,
  inventoryMovements,
  modelEvaluations,
  modelVersions,
  notifications,
  passwordResetTokens,
  pricingRecommendations,
  products,
  promotions,
  sales,
  simulationScenarios,
  users,
} from '../../db/schema.ts';
import { getUserByEmail, getUserByUid } from '../../db/users.ts';
import {
  AuthRequest,
  hashPassword,
  requireAuth,
  signSessionToken,
  verifyPassword,
} from '../../middleware/auth.ts';
import { generateVerifiedBusinessExplanation } from '../ai/geminiExplainer.ts';
import {
  inspectDataset,
  parseNumeric,
  parseUploadedBuffer,
  validateAndAdaptDataset,
} from '../dataset/engine.ts';
import {
  UCI_ATTRIBUTION,
  buildDemoRetailDataset,
  buildUciOnlineRetailIICsvBuffer,
} from '../dataset/uciRetailLoader.ts';
import {
  ForecastAlgorithm,
  PricingObjective,
  aggregateSalesToDailySeries,
  computeVariableCostPerUnit,
  estimateLogLogElasticity,
} from '../ml/engine.ts';
import {
  checkPythonMlServiceStatus,
  fetchPythonModelInfo,
  fetchPythonModelsList,
  runCustomerSegmentation,
  runEvaluateForecastModel,
  runGenerateForecast,
  runPriceOptimization,
  runTrainForecastModel,
} from '../ml/pythonBridge.ts';
import {
  computeInventoryAnalytics,
  computeProfitabilityAnalytics,
  generateBusinessAlerts,
  getOwnedBusiness,
} from '../services/analyticsService.ts';

import {
  SmartReportSnapshot,
  SmartReportType,
  buildSmartReportSnapshot,
  renderBusinessReportPdf,
  resolveReportPeriod,
} from '../services/smartReportService.ts';

export const apiRouter = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

const handleDatasetFileUpload: express.RequestHandler = (req, res, next) => {
  upload.single('file')(req, res, (err: any) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            error: 'File exceeds the 15 MB maximum upload size limit.',
          });
        }
        return res.status(400).json({ error: `File upload error: ${err.message}` });
      }
      return res.status(400).json({ error: err?.message || 'Invalid multipart upload request.' });
    }
    next();
  });
};

const STAGING_TTL_MS = 24 * 60 * 60 * 1000;

async function cleanupExpiredStagedUploads(businessId?: number): Promise<number> {
  const now = new Date();
  const expiredRows = await db
    .select({ id: datasetUploads.id, datasetId: datasetUploads.datasetId })
    .from(datasetUploads)
    .where(
      businessId
        ? and(
            eq(datasetUploads.businessId, businessId),
            lt(datasetUploads.expiresAt, now),
            inArray(datasetUploads.status, ['staged', 'validated', 'failed']),
          )
        : and(
            lt(datasetUploads.expiresAt, now),
            inArray(datasetUploads.status, ['staged', 'validated', 'failed']),
          ),
    );

  if (expiredRows.length === 0) return 0;

  const uploadIds = expiredRows.map((r) => r.id);
  const dsIds = expiredRows.map((r) => r.datasetId);

  await db
    .update(datasetUploads)
    .set({
      status: 'expired',
      rawRows: [],
      errorMessage: 'Staged upload expired after TTL and raw payload was cleaned up.',
      updatedAt: now,
    })
    .where(inArray(datasetUploads.id, uploadIds));

  if (dsIds.length > 0) {
    await db
      .update(datasets)
      .set({ ingestionStatus: 'expired' })
      .where(and(inArray(datasets.id, dsIds), inArray(datasets.ingestionStatus, ['staged', 'validated', 'failed'])));
  }

  return expiredRows.length;
}

function parsePositiveInt(val: unknown): number | null {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function resolveBusinessForUser(req: AuthRequest, res: Response, rawBizId: unknown) {
  const businessId = parsePositiveInt(rawBizId);
  if (!businessId) {
    res.status(400).json({ error: 'Valid numeric businessId is required.' });
    return null;
  }
  const biz = await getOwnedBusiness(businessId, req.user!.uid);
  if (!biz) {
    res.status(403).json({ error: 'Forbidden: Business workspace not found or access denied.' });
    return null;
  }
  return biz;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80:')
    );
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS external URLs are permitted.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('Access to internal/local hostnames is blocked.');
  }
  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error('Access to private or loopback IP addresses is blocked.');
  }
  const resolved = await dns.lookup(hostname, { all: true });
  for (const addr of resolved) {
    if (isPrivateIp(addr.address)) {
      throw new Error('Target domain resolves to a restricted private IP address.');
    }
  }
  return parsed;
}

type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update'>;

async function ingestNormalizedRows(
  executor: DbExecutor,
  businessId: number,
  datasetId: number,
  sourceType: string,
  normalized: ReturnType<typeof validateAndAdaptDataset>['normalizedRows'],
) {
  const existingProds = await executor
    .select()
    .from(products)
    .where(eq(products.businessId, businessId));
  const prodBySku = new Map(existingProds.map((p) => [p.sku.toLowerCase(), p]));

  const existingCusts = await executor
    .select()
    .from(customers)
    .where(eq(customers.businessId, businessId));
  const custByExtId = new Map(
    existingCusts.map((c) => [c.externalCustomerId.toLowerCase(), c]),
  );

  // Aggregate unique products & customers first
  const skuAgg = new Map<
    string,
    {
      sku: string;
      name: string;
      category: string;
      latestPrice: number;
      latestDate: Date;
      unitCost: number | null;
      inventory: number | null;
      leadTimeDays: number | null;
      unitsSold: number;
    }
  >();

  const custAgg = new Map<
    string,
    { externalId: string; country: string | null; lastDate: Date }
  >();

  for (const row of normalized) {
    const key = row.productSku.toLowerCase();
    const cur = skuAgg.get(key);
    if (!cur) {
      skuAgg.set(key, {
        sku: row.productSku,
        name: row.productName,
        category: row.category,
        latestPrice: row.unitPrice,
        latestDate: row.transactionDate,
        unitCost: row.unitCost,
        inventory: row.inventoryLevel,
        leadTimeDays: row.leadTimeDays,
        unitsSold: row.quantity > 0 ? row.quantity : 0,
      });
    } else {
      if (row.transactionDate >= cur.latestDate) {
        cur.latestPrice = row.unitPrice;
        cur.latestDate = row.transactionDate;
        if (row.inventoryLevel !== null) cur.inventory = row.inventoryLevel;
      }
      if (cur.unitCost === null && row.unitCost !== null) cur.unitCost = row.unitCost;
      if (row.quantity > 0) cur.unitsSold += row.quantity;
    }

    if (row.customerId) {
      const cKey = row.customerId.toLowerCase();
      const cCur = custAgg.get(cKey);
      if (!cCur || row.transactionDate > cCur.lastDate) {
        custAgg.set(cKey, {
          externalId: row.customerId,
          country: row.country,
          lastDate: row.transactionDate,
        });
      }
    }
  }

  for (const [key, item] of skuAgg.entries()) {
    const existing = prodBySku.get(key);
    if (existing) {
      const [updated] = await executor
        .update(products)
        .set({
          currentPrice: item.latestPrice,
          ...(item.unitCost !== null ? { procurementCost: item.unitCost } : {}),
          ...(item.inventory !== null ? { currentInventory: item.inventory } : {}),
          ...(item.leadTimeDays !== null ? { leadTimeDays: item.leadTimeDays } : {}),
          historicalUnitsSold: existing.historicalUnitsSold + item.unitsSold,
          updatedAt: new Date(),
        })
        .where(eq(products.id, existing.id))
        .returning();
      prodBySku.set(key, updated);
    } else {
      const [inserted] = await executor
        .insert(products)
        .values({
          businessId,
          datasetId,
          sku: item.sku,
          name: item.name,
          category: item.category,
          currentPrice: item.latestPrice,
          procurementCost: item.unitCost,
          currentInventory: item.inventory,
          leadTimeDays: item.leadTimeDays ?? 7,
          historicalUnitsSold: item.unitsSold,
          dataOrigin: sourceType,
        })
        .returning();
      prodBySku.set(key, inserted);
    }
  }

  const newCustValues: Array<{
    businessId: number;
    externalCustomerId: string;
    country: string | null;
    lastPurchaseAt: Date;
  }> = [];
  for (const [cKey, cItem] of custAgg.entries()) {
    if (!custByExtId.has(cKey)) {
      newCustValues.push({
        businessId,
        externalCustomerId: cItem.externalId,
        country: cItem.country,
        lastPurchaseAt: cItem.lastDate,
      });
    }
  }
  if (newCustValues.length > 0) {
    const insertedCusts = await executor.insert(customers).values(newCustValues).returning();
    for (const c of insertedCusts) {
      custByExtId.set(c.externalCustomerId.toLowerCase(), c);
    }
  }

  const salesValues = normalized.map((r) => {
    const p = prodBySku.get(r.productSku.toLowerCase())!;
    const c = r.customerId ? custByExtId.get(r.customerId.toLowerCase()) : null;
    return {
      businessId,
      productId: p.id,
      customerId: c ? c.id : null,
      datasetId,
      invoiceNo: r.invoiceNo,
      transactionDate: r.transactionDate,
      unitPrice: r.unitPrice,
      quantity: r.quantity,
      totalRevenue: r.totalRevenue,
      discountPct: r.discountPct,
      isPromotion: r.isPromotion,
      isReturn: r.isReturn,
      channel: r.channel,
    };
  });

  // Insert in chunks of 500
  for (let i = 0; i < salesValues.length; i += 500) {
    await executor.insert(sales).values(salesValues.slice(i, i + 500));
  }

  return {
    productsProcessed: skuAgg.size,
    customersProcessed: custAgg.size,
    salesInserted: salesValues.length,
  };
}

// ==========================================
// 1. AUTHENTICATION & USER PROFILE
// ==========================================

apiRouter.post('/auth/register', async (req, res) => {
  try {
    const { email, password, displayName } = req.body || {};
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required.' });
    }
    if (!password || typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = await getUserByEmail(normalizedEmail);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const uid = `local_${crypto.randomUUID()}`;
    const passwordHash = hashPassword(password);
    const [created] = await db
      .insert(users)
      .values({
        uid,
        email: normalizedEmail,
        passwordHash,
        displayName:
          typeof displayName === 'string' && displayName.trim()
            ? displayName.trim()
            : normalizedEmail.split('@')[0],
      })
      .returning();

    const token = signSessionToken(created.uid, created.email);
    res.status(201).json({
      token,
      user: {
        uid: created.uid,
        email: created.email,
        displayName: created.displayName,
        photoUrl: created.photoUrl,
      },
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

apiRouter.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const user = await getUserByEmail(email.trim().toLowerCase());
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    const token = signSessionToken(user.uid, user.email);
    res.json({
      token,
      user: {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        photoUrl: user.photoUrl,
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed.' });
  }
});

apiRouter.post('/auth/recover', async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email || typeof email !== 'string') {
      return res.status(400).json({ error: 'Email is required.' });
    }
    const user = await getUserByEmail(email.trim().toLowerCase());
    if (user && user.passwordHash) {
      const rawToken = crypto.randomBytes(24).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      await db.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 3600 * 1000),
      });
      const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
      return res.json({
        message: smtpConfigured
          ? 'Password reset instructions have been sent to your email.'
          : 'Password reset token generated. Note: SMTP email provider is not configured on this server; contact your administrator or use Google Sign-In.',
        smtpConfigured,
      });
    }
    res.json({
      message:
        'If an email/password account exists for this address, recovery instructions have been processed. Google Sign-In accounts manage passwords via Google.',
      smtpConfigured: Boolean(process.env.SMTP_HOST),
    });
  } catch (err) {
    console.error('Recover error:', err);
    res.status(500).json({ error: 'Password recovery failed.' });
  }
});

apiRouter.get('/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const owned = await db
      .select()
      .from(businesses)
      .where(eq(businesses.ownerUid, req.user!.uid))
      .orderBy(desc(businesses.createdAt));
    res.json({ user: req.user, businesses: owned });
  } catch (err) {
    console.error('Auth me error:', err);
    res.status(500).json({ error: 'Failed to load user profile.' });
  }
});

apiRouter.put('/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { displayName } = req.body || {};
    if (!displayName || typeof displayName !== 'string') {
      return res.status(400).json({ error: 'Display name is required.' });
    }
    const [updated] = await db
      .update(users)
      .set({ displayName: displayName.trim(), updatedAt: new Date() })
      .where(eq(users.uid, req.user!.uid))
      .returning();
    res.json({ user: updated });
  } catch (err) {
    console.error('Profile update error:', err);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

// ==========================================
// 2. BUSINESSES & DEMO WORKSPACE
// ==========================================

apiRouter.get('/businesses', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(businesses)
      .where(eq(businesses.ownerUid, req.user!.uid))
      .orderBy(desc(businesses.createdAt));
    res.json({ businesses: rows });
  } catch (err) {
    console.error('Get businesses error:', err);
    res.status(500).json({ error: 'Failed to fetch businesses.' });
  }
});

apiRouter.post('/businesses', requireAuth, async (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    if (!b.name || typeof b.name !== 'string' || !b.name.trim()) {
      return res.status(400).json({ error: 'Business name is required.' });
    }
    const [created] = await db
      .insert(businesses)
      .values({
        ownerUid: req.user!.uid,
        name: b.name.trim(),
        category: b.category || 'Retail',
        location: b.location || 'India',
        currency: b.currency || 'INR',
        salesChannels: Array.isArray(b.salesChannels) ? b.salesChannels : ['Direct Web'],
        objectives: Array.isArray(b.objectives) ? b.objectives : ['Maximize Profit'],
        pricingStrategy: b.pricingStrategy || 'maximize_profit',
        minSellingPrice: Number(b.minSellingPrice ?? 1),
        maxSellingPrice: Number(b.maxSellingPrice ?? 100000),
        targetProfitMargin: Number(b.targetProfitMargin ?? 20),
        maxDiscountPct: Number(b.maxDiscountPct ?? 30),
        minStockLevel: Number(b.minStockLevel ?? 10),
        reorderThreshold: Number(b.reorderThreshold ?? 25),
        defaultLeadTimeDays: Number(b.defaultLeadTimeDays ?? 7),
        safetyStockDays: Number(b.safetyStockDays ?? 5),
        isDemo: false,
      })
      .returning();
    res.status(201).json({ business: created });
  } catch (err) {
    console.error('Create business error:', err);
    res.status(500).json({ error: 'Failed to create business profile.' });
  }
});

apiRouter.put('/businesses/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.params.id);
    if (!biz) return;
    const b = req.body || {};
    const [updated] = await db
      .update(businesses)
      .set({
        ...(b.name ? { name: String(b.name).trim() } : {}),
        ...(b.category ? { category: String(b.category) } : {}),
        ...(b.location ? { location: String(b.location) } : {}),
        ...(b.currency ? { currency: String(b.currency) } : {}),
        ...(Array.isArray(b.salesChannels) ? { salesChannels: b.salesChannels } : {}),
        ...(Array.isArray(b.objectives) ? { objectives: b.objectives } : {}),
        ...(b.pricingStrategy ? { pricingStrategy: String(b.pricingStrategy) } : {}),
        ...(b.minSellingPrice !== undefined ? { minSellingPrice: Number(b.minSellingPrice) } : {}),
        ...(b.maxSellingPrice !== undefined ? { maxSellingPrice: Number(b.maxSellingPrice) } : {}),
        ...(b.targetProfitMargin !== undefined ? { targetProfitMargin: Number(b.targetProfitMargin) } : {}),
        ...(b.maxDiscountPct !== undefined ? { maxDiscountPct: Number(b.maxDiscountPct) } : {}),
        ...(b.minStockLevel !== undefined ? { minStockLevel: Number(b.minStockLevel) } : {}),
        ...(b.reorderThreshold !== undefined ? { reorderThreshold: Number(b.reorderThreshold) } : {}),
        ...(b.defaultLeadTimeDays !== undefined ? { defaultLeadTimeDays: Number(b.defaultLeadTimeDays) } : {}),
        ...(b.safetyStockDays !== undefined ? { safetyStockDays: Number(b.safetyStockDays) } : {}),
        ...(b.notificationPrefs ? { notificationPrefs: b.notificationPrefs } : {}),
        ...(b.externalWebhookUrl !== undefined ? { externalWebhookUrl: b.externalWebhookUrl || null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(businesses.id, biz.id))
      .returning();
    res.json({ business: updated });
  } catch (err) {
    console.error('Update business error:', err);
    res.status(500).json({ error: 'Failed to update business settings.' });
  }
});

apiRouter.post('/businesses/demo-workspace', requireAuth, async (req: AuthRequest, res) => {
  try {
    const existingDemo = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.ownerUid, req.user!.uid), eq(businesses.isDemo, true)))
      .limit(1);

    if (existingDemo[0]) {
      return res.json({ business: existingDemo[0], alreadyExists: true });
    }

    const [demoBiz] = await db
      .insert(businesses)
      .values({
        ownerUid: req.user!.uid,
        name: 'DEMO Workspace — OmniRetail India',
        category: 'E-commerce',
        location: 'Bengaluru, India',
        currency: 'INR',
        salesChannels: ['Direct Web', 'Marketplace'],
        objectives: ['Maximize Profit', 'Optimize Inventory'],
        pricingStrategy: 'maximize_profit',
        minSellingPrice: 100,
        maxSellingPrice: 25000,
        targetProfitMargin: 22,
        maxDiscountPct: 25,
        isDemo: true,
      })
      .returning();

    const demoData = buildDemoRetailDataset();
    const inspection = inspectDataset(demoData.csvBuffer, 'demo_omniretail.csv');
    const validated = validateAndAdaptDataset(inspection.rawRows, inspection.suggestedMapping);

    const [ds] = await db
      .insert(datasets)
      .values({
        businessId: demoBiz.id,
        name: 'DEMO Retail Dataset (60 Days)',
        sourceType: 'demo',
        fileName: 'demo_omniretail.csv',
        fileFormat: 'csv',
        rowCount: inspection.rowCount,
        validRowCount: validated.normalizedRows.length,
        compatibilityStatus: validated.compatibilityStatus,
        supportedFeatures: validated.supportedFeatures,
        detectedColumns: inspection.detectedColumns,
        columnMapping: inspection.suggestedMapping,
        qualityReport: validated.qualityReport as unknown as Record<string, unknown>,
        preprocessingLog: validated.preprocessingLog,
        rawRowsSample: inspection.rawRows.slice(0, 25),
        attribution: 'Synthetic Demonstration Dataset — strictly isolated from actual business workspaces.',
      })
      .returning();

    await ingestNormalizedRows(db, demoBiz.id, ds.id, 'demo', validated.normalizedRows);

    // Populate operational product costs & inventory in Demo workspace
    const demoProds = await db
      .select()
      .from(products)
      .where(eq(products.businessId, demoBiz.id));
    for (const meta of demoData.productsMeta) {
      const match = demoProds.find((p) => p.sku === meta.sku);
      if (match) {
        await db
          .update(products)
          .set({
            deliveryCost: meta.deliveryCost,
            marketingCost: meta.marketingCost,
            warehousingCost: meta.warehousingCost,
            platformCommissionPct: meta.platformCommissionPct,
            currentInventory: meta.currentInventory,
            minStockLevel: meta.minStockLevel,
            leadTimeDays: meta.leadTimeDays,
            safetyStock: meta.safetyStock,
          })
          .where(eq(products.id, match.id));
      }
    }

    // Add Demo competitor records
    const compNameMap = new Map<string, number>();
    for (const c of demoData.competitors) {
      let compId = compNameMap.get(c.competitorName);
      if (!compId) {
        const [comp] = await db
          .insert(competitors)
          .values({
            businessId: demoBiz.id,
            name: c.competitorName,
            sourceType: 'manual',
            notes: 'Demo workspace benchmark',
          })
          .returning();
        compId = comp.id;
        compNameMap.set(c.competitorName, compId);
      }
      const prod = demoProds.find((p) => p.sku === c.sku);
      if (prod) {
        await db.insert(competitorPrices).values({
          businessId: demoBiz.id,
          competitorId: compId,
          productId: prod.id,
          competitorPrice: c.price,
          currency: 'INR',
          sourceLabel: c.sourceLabel,
        });
      }
    }

    res.status(201).json({ business: demoBiz, dataset: ds, alreadyExists: false });
  } catch (err) {
    console.error('Demo workspace creation failed:', err);
    res.status(500).json({ error: 'Failed to create Demo workspace.' });
  }
});

// ==========================================
// 3. PRODUCTS CRUD & IMPORT
// ==========================================

apiRouter.get('/products', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const rows = await db
      .select()
      .from(products)
      .where(eq(products.businessId, biz.id))
      .orderBy(desc(products.updatedAt));
    res.json({ products: rows });
  } catch (err) {
    console.error('Get products error:', err);
    res.status(500).json({ error: 'Failed to fetch products.' });
  }
});

apiRouter.post('/products', requireAuth, async (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const biz = await resolveBusinessForUser(req, res, b.businessId);
    if (!biz) return;
    if (!b.sku || !b.name) {
      return res.status(400).json({ error: 'Product SKU and Name are required.' });
    }
    const price = Number(b.currentPrice);
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: 'Selling price must be greater than 0.' });
    }

    const [created] = await db
      .insert(products)
      .values({
        businessId: biz.id,
        sku: String(b.sku).trim(),
        name: String(b.name).trim(),
        category: String(b.category || 'General').trim(),
        description: String(b.description || ''),
        currentPrice: price,
        procurementCost:
          b.procurementCost !== null && b.procurementCost !== undefined && b.procurementCost !== ''
            ? Number(b.procurementCost)
            : null,
        deliveryCost: Number(b.deliveryCost ?? 0),
        marketingCost: Number(b.marketingCost ?? 0),
        warehousingCost: Number(b.warehousingCost ?? 0),
        platformCommissionPct: Number(b.platformCommissionPct ?? 0),
        otherExpenses: Number(b.otherExpenses ?? 0),
        currentInventory:
          b.currentInventory !== null && b.currentInventory !== undefined && b.currentInventory !== ''
            ? Math.max(0, Math.round(Number(b.currentInventory)))
            : null,
        minStockLevel: Math.max(0, Math.round(Number(b.minStockLevel ?? biz.minStockLevel))),
        leadTimeDays: Math.max(1, Math.round(Number(b.leadTimeDays ?? biz.defaultLeadTimeDays))),
        safetyStock: Math.max(0, Math.round(Number(b.safetyStock ?? 15))),
        dataOrigin: 'user_entered',
      })
      .returning();

    res.status(201).json({ product: created });
  } catch (err) {
    console.error('Create product error:', err);
    res.status(500).json({ error: 'Failed to create product.' });
  }
});

apiRouter.put('/products/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const prodId = parsePositiveInt(req.params.id);
    if (!prodId) return res.status(400).json({ error: 'Valid product ID is required.' });
    const existingRows = await db.select().from(products).where(eq(products.id, prodId)).limit(1);
    const existing = existingRows[0];
    if (!existing) return res.status(404).json({ error: 'Product not found.' });

    const biz = await getOwnedBusiness(existing.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    const b = req.body || {};
    if (b.currentPrice !== undefined && (!Number.isFinite(Number(b.currentPrice)) || Number(b.currentPrice) <= 0)) {
      return res.status(400).json({ error: 'Selling price must be > 0.' });
    }

    const [updated] = await db
      .update(products)
      .set({
        ...(b.sku ? { sku: String(b.sku).trim() } : {}),
        ...(b.name ? { name: String(b.name).trim() } : {}),
        ...(b.category ? { category: String(b.category).trim() } : {}),
        ...(b.description !== undefined ? { description: String(b.description) } : {}),
        ...(b.currentPrice !== undefined ? { currentPrice: Number(b.currentPrice) } : {}),
        ...(b.procurementCost !== undefined
          ? {
              procurementCost:
                b.procurementCost === null || b.procurementCost === ''
                  ? null
                  : Number(b.procurementCost),
            }
          : {}),
        ...(b.deliveryCost !== undefined ? { deliveryCost: Number(b.deliveryCost) } : {}),
        ...(b.marketingCost !== undefined ? { marketingCost: Number(b.marketingCost) } : {}),
        ...(b.warehousingCost !== undefined ? { warehousingCost: Number(b.warehousingCost) } : {}),
        ...(b.platformCommissionPct !== undefined
          ? { platformCommissionPct: Number(b.platformCommissionPct) }
          : {}),
        ...(b.otherExpenses !== undefined ? { otherExpenses: Number(b.otherExpenses) } : {}),
        ...(b.currentInventory !== undefined
          ? {
              currentInventory:
                b.currentInventory === null || b.currentInventory === ''
                  ? null
                  : Math.max(0, Math.round(Number(b.currentInventory))),
            }
          : {}),
        ...(b.minStockLevel !== undefined ? { minStockLevel: Number(b.minStockLevel) } : {}),
        ...(b.leadTimeDays !== undefined ? { leadTimeDays: Number(b.leadTimeDays) } : {}),
        ...(b.safetyStock !== undefined ? { safetyStock: Number(b.safetyStock) } : {}),
        updatedAt: new Date(),
      })
      .where(eq(products.id, existing.id))
      .returning();

    res.json({ product: updated });
  } catch (err) {
    console.error('Update product error:', err);
    res.status(500).json({ error: 'Failed to update product.' });
  }
});

apiRouter.delete('/products/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const prodId = parsePositiveInt(req.params.id);
    if (!prodId) return res.status(400).json({ error: 'Valid product ID is required.' });
    const existingRows = await db.select().from(products).where(eq(products.id, prodId)).limit(1);
    const existing = existingRows[0];
    if (!existing) return res.status(404).json({ error: 'Product not found.' });

    const biz = await getOwnedBusiness(existing.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    await db.delete(products).where(eq(products.id, existing.id));
    res.json({ deleted: true, id: existing.id });
  } catch (err) {
    console.error('Delete product error:', err);
    res.status(500).json({ error: 'Failed to delete product.' });
  }
});

apiRouter.post('/products/import', requireAuth, handleDatasetFileUpload, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.body?.businessId);
    if (!biz) return;
    if (!req.file) return res.status(400).json({ error: 'CSV or XLSX file is required.' });
    if (!req.file.buffer || req.file.size === 0) {
      return res.status(400).json({ error: `Selected file "${req.file.originalname}" is empty (0 bytes).` });
    }

    const { rows } = parseUploadedBuffer(req.file.buffer, req.file.originalname);
    let imported = 0;
    for (const r of rows) {
      const sku = String(r.sku || r.SKU || r.StockCode || r.product_id || '').trim();
      const name = String(r.name || r.Name || r.Product || r.Description || r.Item_Name || '').trim();
      const price = parseNumeric(r.currentPrice || r.price || r.Price || r.Selling_Price);
      if (!sku || !name || price === null || price <= 0) continue;

      const cost = parseNumeric(r.procurementCost || r.cost || r.Cost || r.Unit_Cost);
      const inv = parseNumeric(r.currentInventory || r.inventory || r.Stock);
      await db.insert(products).values({
        businessId: biz.id,
        sku,
        name,
        category: String(r.category || r.Category || 'General'),
        currentPrice: price,
        procurementCost: cost,
        deliveryCost: parseNumeric(r.deliveryCost) ?? 0,
        marketingCost: parseNumeric(r.marketingCost) ?? 0,
        warehousingCost: parseNumeric(r.warehousingCost) ?? 0,
        platformCommissionPct: parseNumeric(r.platformCommissionPct) ?? 0,
        currentInventory: inv !== null ? Math.round(inv) : null,
        minStockLevel: Math.round(parseNumeric(r.minStockLevel) ?? biz.minStockLevel),
        dataOrigin: 'user_upload',
      });
      imported++;
    }
    res.json({ imported });
  } catch (err: any) {
    console.error('Product import error:', err);
    res.status(400).json({ error: err?.message || 'Product import failed.' });
  }
});

// ==========================================
// 4. UNIVERSAL DATASET ACQUISITION & ADAPTATION
// ==========================================

apiRouter.get('/datasets', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    await cleanupExpiredStagedUploads(biz.id);
    const rows = await db
      .select()
      .from(datasets)
      .where(eq(datasets.businessId, biz.id))
      .orderBy(desc(datasets.createdAt));
    res.json({ datasets: rows });
  } catch (err) {
    console.error('Get datasets error:', err);
    res.status(500).json({ error: 'Failed to load datasets.' });
  }
});

apiRouter.get('/datasets/staged', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    await cleanupExpiredStagedUploads(biz.id);

    const stagedRows = await db
      .select()
      .from(datasetUploads)
      .where(
        and(
          eq(datasetUploads.businessId, biz.id),
          eq(datasetUploads.userUid, req.user!.uid),
          inArray(datasetUploads.status, ['staged', 'validated', 'failed']),
        ),
      )
      .orderBy(desc(datasetUploads.updatedAt));

    const dsIds = stagedRows.map((s) => s.datasetId);
    const dsList =
      dsIds.length > 0
        ? await db.select().from(datasets).where(inArray(datasets.id, dsIds))
        : [];
    const dsMap = new Map(dsList.map((d) => [d.id, d]));

    const staged = stagedRows.map((s) => {
      const ds = dsMap.get(s.datasetId);
      return {
        uploadId: s.uploadId,
        datasetId: s.datasetId,
        status: s.status,
        fileName: s.fileName,
        fileFormat: s.fileFormat,
        totalRows: s.totalRows,
        columnMapping: s.columnMapping,
        qualityReport: s.qualityReport,
        errorMessage: s.errorMessage,
        expiresAt: s.expiresAt,
        createdAt: s.createdAt,
        detectedColumns: ds?.detectedColumns || [],
        compatibilityStatus: ds?.compatibilityStatus || 'partially_compatible',
        supportedFeatures: ds?.supportedFeatures || [],
        previewRows: Array.isArray(s.rawRows) ? s.rawRows.slice(0, 10) : [],
      };
    });

    res.json({ staged });
  } catch (err) {
    console.error('Get staged datasets error:', err);
    res.status(500).json({ error: 'Failed to load staged datasets.' });
  }
});

apiRouter.post('/datasets/staged/cleanup', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.body?.businessId ?? req.query.businessId);
    if (!biz) return;
    const cleanedCount = await cleanupExpiredStagedUploads(biz.id);
    res.json({ cleanedCount });
  } catch (err) {
    console.error('Staged cleanup error:', err);
    res.status(500).json({ error: 'Failed to clean up expired staged uploads.' });
  }
});

apiRouter.delete('/datasets/staged/:uploadId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uploadId = String(req.params.uploadId || '').trim();
    if (!uploadId) return res.status(400).json({ error: 'Valid uploadId is required.' });

    const [staged] = await db
      .select()
      .from(datasetUploads)
      .where(eq(datasetUploads.uploadId, uploadId))
      .limit(1);
    if (!staged) return res.status(404).json({ error: 'Staged upload not found.' });

    const biz = await getOwnedBusiness(staged.businessId, req.user!.uid);
    if (!biz || staged.userUid !== req.user!.uid) {
      return res.status(403).json({ error: 'Forbidden: unauthorized access to staged upload.' });
    }
    if (staged.status === 'ingested') {
      return res.status(409).json({ error: 'Cannot discard an already-ingested dataset upload.' });
    }

    await db.delete(datasets).where(eq(datasets.id, staged.datasetId));
    res.json({ deleted: true, uploadId });
  } catch (err) {
    console.error('Delete staged upload error:', err);
    res.status(500).json({ error: 'Failed to discard staged upload.' });
  }
});

apiRouter.post('/datasets/upload', requireAuth, handleDatasetFileUpload, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.body?.businessId);
    if (!biz) return;
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a CSV, XLSX, or XLS file to upload.' });
    }
    if (!req.file.buffer || req.file.size === 0) {
      return res.status(400).json({ error: `Selected file "${req.file.originalname}" is empty (0 bytes).` });
    }

    await cleanupExpiredStagedUploads(biz.id);

    const fileChecksum = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
    const [duplicateIngested] = await db
      .select({ id: datasetUploads.id, fileName: datasetUploads.fileName, ingestedAt: datasetUploads.ingestedAt })
      .from(datasetUploads)
      .where(
        and(
          eq(datasetUploads.businessId, biz.id),
          eq(datasetUploads.fileChecksum, fileChecksum),
          eq(datasetUploads.status, 'ingested'),
        ),
      )
      .limit(1);

    if (duplicateIngested) {
      return res.status(409).json({
        error: `Duplicate dataset upload prevented: "${req.file.originalname}" matches an identical file ("${duplicateIngested.fileName}") already ingested into this workspace.`,
      });
    }

    const inspection = inspectDataset(req.file.buffer, req.file.originalname);
    const initialValidation = validateAndAdaptDataset(
      inspection.rawRows,
      inspection.suggestedMapping,
      inspection.detectedColumns,
    );

    const datasetName =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : req.file.originalname;

    const uploadId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + STAGING_TTL_MS);

    const created = await db.transaction(async (tx) => {
      const [dsRow] = await tx
        .insert(datasets)
        .values({
          businessId: biz.id,
          uploadId,
          ingestionStatus: 'staged',
          name: datasetName,
          sourceType: 'user_upload',
          fileName: req.file!.originalname,
          fileFormat: inspection.fileFormat,
          rowCount: inspection.rowCount,
          validRowCount: initialValidation.normalizedRows.length,
          compatibilityStatus: initialValidation.compatibilityStatus,
          supportedFeatures: initialValidation.supportedFeatures,
          detectedColumns: inspection.detectedColumns,
          columnMapping: inspection.suggestedMapping,
          qualityReport: initialValidation.qualityReport as unknown as Record<string, unknown>,
          preprocessingLog: [
            `Staged under uploadId ${uploadId}; awaiting user confirmation before ingestion.`,
            ...initialValidation.preprocessingLog,
          ],
          rawRowsSample: inspection.rawRows.slice(0, 50),
        })
        .returning();

      await tx.insert(datasetUploads).values({
        uploadId,
        businessId: biz.id,
        userUid: req.user!.uid,
        datasetId: dsRow.id,
        fileName: req.file!.originalname,
        fileFormat: inspection.fileFormat,
        fileChecksum,
        fileSizeBytes: req.file!.size,
        status: 'staged',
        totalRows: inspection.rowCount,
        rawRows: inspection.rawRows,
        columnMapping: inspection.suggestedMapping,
        qualityReport: initialValidation.qualityReport as unknown as Record<string, unknown>,
        expiresAt,
      });

      return dsRow;
    });

    res.status(201).json({
      uploadId,
      uploadStatus: 'staged',
      expiresAt: expiresAt.toISOString(),
      dataset: created,
      detectedColumns: inspection.detectedColumns,
      suggestedMapping: inspection.suggestedMapping,
      previewRows: inspection.rawRows.slice(0, 10),
      qualityReport: initialValidation.qualityReport,
      compatibilityStatus: initialValidation.compatibilityStatus,
      supportedFeatures: initialValidation.supportedFeatures,
      limitations: initialValidation.limitations,
    });
  } catch (err: any) {
    console.error('Dataset upload error:', err);
    res.status(400).json({ error: err?.message || 'Dataset inspection failed.' });
  }
});

apiRouter.post('/datasets/validate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, uploadId, datasetId, columnMapping, rows: inlineRows } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    let rowsToValidate: Array<Record<string, unknown>> = [];
    let stagedRecord: typeof datasetUploads.$inferSelect | null = null;
    let detectedCols: any = undefined;

    if (Array.isArray(inlineRows) && inlineRows.length > 0) {
      rowsToValidate = inlineRows;
    } else if (uploadId || datasetId) {
      const dsId = datasetId ? parsePositiveInt(datasetId) : null;
      const [staged] = await db
        .select()
        .from(datasetUploads)
        .where(
          uploadId
            ? eq(datasetUploads.uploadId, String(uploadId))
            : eq(datasetUploads.datasetId, dsId || -1),
        )
        .limit(1);

      if (staged) {
        if (staged.businessId !== biz.id || staged.userUid !== req.user!.uid) {
          return res.status(403).json({ error: 'Forbidden: unauthorized access to staged dataset.' });
        }
        if (staged.status === 'expired' || staged.expiresAt < new Date()) {
          await db
            .update(datasetUploads)
            .set({ status: 'expired', rawRows: [], updatedAt: new Date() })
            .where(eq(datasetUploads.id, staged.id));
          await db
            .update(datasets)
            .set({ ingestionStatus: 'expired' })
            .where(eq(datasets.id, staged.datasetId));
          return res.status(410).json({ error: 'Staged upload has expired. Please re-upload the file.' });
        }
        stagedRecord = staged;
        rowsToValidate = Array.isArray(staged.rawRows) ? staged.rawRows : [];
        const [ds] = await db.select().from(datasets).where(eq(datasets.id, staged.datasetId)).limit(1);
        detectedCols = ds?.detectedColumns;
      } else if (dsId) {
        const [ds] = await db
          .select()
          .from(datasets)
          .where(and(eq(datasets.id, dsId), eq(datasets.businessId, biz.id)))
          .limit(1);
        if (!ds) return res.status(404).json({ error: 'Dataset not found.' });
        rowsToValidate = Array.isArray(ds.rawRowsSample) ? ds.rawRowsSample : [];
        detectedCols = ds.detectedColumns;
      }
    }

    const mappingToUse = columnMapping || stagedRecord?.columnMapping || {};
    const result = validateAndAdaptDataset(rowsToValidate, mappingToUse, detectedCols);

    if (stagedRecord) {
      const nextStatus = stagedRecord.status === 'ingested' ? 'ingested' : 'validated';
      await db.transaction(async (tx) => {
        await tx
          .update(datasetUploads)
          .set({
            status: nextStatus,
            columnMapping: mappingToUse,
            qualityReport: result.qualityReport as unknown as Record<string, unknown>,
            errorMessage: null,
            updatedAt: new Date(),
          })
          .where(eq(datasetUploads.id, stagedRecord!.id));

        await tx
          .update(datasets)
          .set({
            ingestionStatus: nextStatus,
            columnMapping: mappingToUse,
            validRowCount: result.normalizedRows.length,
            compatibilityStatus: result.compatibilityStatus,
            supportedFeatures: result.supportedFeatures,
            qualityReport: result.qualityReport as unknown as Record<string, unknown>,
            preprocessingLog: result.preprocessingLog,
          })
          .where(eq(datasets.id, stagedRecord!.datasetId));
      });
    }

    res.json({
      uploadId: stagedRecord?.uploadId ?? null,
      uploadStatus: stagedRecord ? (stagedRecord.status === 'ingested' ? 'ingested' : 'validated') : 'inline',
      compatibilityStatus: result.compatibilityStatus,
      supportedFeatures: result.supportedFeatures,
      limitations: result.limitations,
      qualityReport: result.qualityReport,
      preprocessingLog: result.preprocessingLog,
      validRowCount: result.normalizedRows.length,
    });
  } catch (err: any) {
    console.error('Dataset validate error:', err);
    res.status(400).json({ error: err?.message || 'Validation failed.' });
  }
});

apiRouter.post('/datasets/map-columns', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, uploadId, datasetId, columnMapping } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const dsId = datasetId ? parsePositiveInt(datasetId) : null;
    if (!uploadId && !dsId) {
      return res.status(400).json({ error: 'Valid uploadId or datasetId is required.' });
    }

    const [staged] = await db
      .select()
      .from(datasetUploads)
      .where(
        uploadId
          ? eq(datasetUploads.uploadId, String(uploadId))
          : eq(datasetUploads.datasetId, dsId!),
      )
      .limit(1);

    if (!staged) {
      return res.status(404).json({ error: 'Staged upload record not found.' });
    }
    if (staged.businessId !== biz.id || staged.userUid !== req.user!.uid) {
      return res.status(403).json({ error: 'Forbidden: unauthorized access to staged dataset.' });
    }
    if (staged.status === 'expired' || staged.expiresAt < new Date()) {
      await db
        .update(datasetUploads)
        .set({ status: 'expired', rawRows: [], updatedAt: new Date() })
        .where(eq(datasetUploads.id, staged.id));
      await db
        .update(datasets)
        .set({ ingestionStatus: 'expired' })
        .where(eq(datasets.id, staged.datasetId));
      return res.status(410).json({ error: 'Staged upload has expired. Please re-upload the file.' });
    }
    if (staged.status === 'ingested') {
      return res.status(409).json({
        error: 'Duplicate ingestion prevented: this staged upload has already been ingested.',
      });
    }
    if (staged.status === 'ingesting') {
      return res.status(409).json({
        error: 'Ingestion is already in progress for this upload.',
      });
    }

    const [dupChecksum] = await db
      .select({ id: datasetUploads.id, fileName: datasetUploads.fileName })
      .from(datasetUploads)
      .where(
        and(
          eq(datasetUploads.businessId, biz.id),
          eq(datasetUploads.fileChecksum, staged.fileChecksum),
          eq(datasetUploads.status, 'ingested'),
        ),
      )
      .limit(1);
    if (dupChecksum) {
      return res.status(409).json({
        error: `Duplicate ingestion prevented: identical file ("${dupChecksum.fileName}") was already ingested into this workspace.`,
      });
    }

    const [ds] = await db
      .select()
      .from(datasets)
      .where(and(eq(datasets.id, staged.datasetId), eq(datasets.businessId, biz.id)))
      .limit(1);
    if (!ds) return res.status(404).json({ error: 'Dataset metadata not found.' });

    const effectiveMapping = columnMapping || staged.columnMapping || {};

    // Atomically lock staged upload to prevent concurrent duplicate ingestion
    const claimed = await db
      .update(datasetUploads)
      .set({
        status: 'ingesting',
        columnMapping: effectiveMapping,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(datasetUploads.id, staged.id),
          inArray(datasetUploads.status, ['staged', 'validated', 'failed']),
        ),
      )
      .returning({ id: datasetUploads.id });

    if (claimed.length === 0) {
      return res.status(409).json({
        error: 'Duplicate or concurrent ingestion blocked.',
      });
    }

    const rawRows = Array.isArray(staged.rawRows) ? staged.rawRows : [];
    const adapted = validateAndAdaptDataset(rawRows, effectiveMapping, ds.detectedColumns);

    if (adapted.compatibilityStatus === 'incompatible' || adapted.normalizedRows.length === 0) {
      const errMsg = 'Dataset failed compatibility checks and could not be ingested.';
      await db.transaction(async (tx) => {
        await tx
          .update(datasetUploads)
          .set({
            status: 'failed',
            errorMessage: errMsg,
            qualityReport: adapted.qualityReport as unknown as Record<string, unknown>,
            updatedAt: new Date(),
          })
          .where(eq(datasetUploads.id, staged.id));

        await tx
          .update(datasets)
          .set({
            ingestionStatus: 'failed',
            columnMapping: effectiveMapping,
            validRowCount: 0,
            compatibilityStatus: adapted.compatibilityStatus,
            supportedFeatures: adapted.supportedFeatures,
            qualityReport: adapted.qualityReport as unknown as Record<string, unknown>,
            preprocessingLog: adapted.preprocessingLog,
          })
          .where(eq(datasets.id, ds.id));
      });

      return res.status(422).json({
        error: errMsg,
        uploadId: staged.uploadId,
        uploadStatus: 'failed',
        limitations: adapted.limitations,
        qualityReport: adapted.qualityReport,
      });
    }

    try {
      const result = await db.transaction(async (tx) => {
        const ingestStats = await ingestNormalizedRows(
          tx,
          biz.id,
          ds.id,
          ds.sourceType,
          adapted.normalizedRows,
        );

        const ingestedAt = new Date();
        const [updatedDs] = await tx
          .update(datasets)
          .set({
            ingestionStatus: 'ingested',
            columnMapping: effectiveMapping,
            validRowCount: adapted.normalizedRows.length,
            compatibilityStatus: adapted.compatibilityStatus,
            supportedFeatures: adapted.supportedFeatures,
            qualityReport: adapted.qualityReport as unknown as Record<string, unknown>,
            preprocessingLog: adapted.preprocessingLog,
          })
          .where(eq(datasets.id, ds.id))
          .returning();

        await tx
          .update(datasetUploads)
          .set({
            status: 'ingested',
            ingestedAt,
            errorMessage: null,
            columnMapping: effectiveMapping,
            qualityReport: adapted.qualityReport as unknown as Record<string, unknown>,
            updatedAt: ingestedAt,
          })
          .where(eq(datasetUploads.id, staged.id));

        return { updatedDs, ingestStats };
      });

      res.json({
        uploadId: staged.uploadId,
        uploadStatus: 'ingested',
        dataset: result.updatedDs,
        ingestStats: result.ingestStats,
        compatibilityStatus: adapted.compatibilityStatus,
        supportedFeatures: adapted.supportedFeatures,
        limitations: adapted.limitations,
        qualityReport: adapted.qualityReport,
      });
    } catch (txErr: any) {
      const errMsg = txErr?.message || 'Ingestion failed and was rolled back.';
      await db
        .update(datasetUploads)
        .set({ status: 'failed', errorMessage: errMsg, updatedAt: new Date() })
        .where(eq(datasetUploads.id, staged.id));
      await db
        .update(datasets)
        .set({ ingestionStatus: 'failed' })
        .where(eq(datasets.id, ds.id));
      throw txErr;
    }
  } catch (err: any) {
    console.error('Map columns error:', err);
    res.status(500).json({ error: err?.message || 'Failed to apply column mapping and ingest rows.' });
  }
});

apiRouter.post('/datasets/load-uci', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.body?.businessId);
    if (!biz) return;

    const uciBuffer = buildUciOnlineRetailIICsvBuffer();
    const inspection = inspectDataset(uciBuffer, 'uci_online_retail_ii_verified.csv');
    const adapted = validateAndAdaptDataset(
      inspection.rawRows,
      inspection.suggestedMapping,
      inspection.detectedColumns,
    );

    const { created, ingestStats } = await db.transaction(async (tx) => {
      const [dsRow] = await tx
        .insert(datasets)
        .values({
          businessId: biz.id,
          ingestionStatus: 'ingested',
          name: 'UCI Online Retail II (Public Benchmark)',
          sourceType: 'public_uci_retail_ii',
          fileName: 'uci_online_retail_ii_verified.csv',
          fileFormat: 'csv',
          rowCount: inspection.rowCount,
          validRowCount: adapted.normalizedRows.length,
          compatibilityStatus: adapted.compatibilityStatus,
          supportedFeatures: adapted.supportedFeatures,
          detectedColumns: inspection.detectedColumns,
          columnMapping: inspection.suggestedMapping,
          qualityReport: adapted.qualityReport as unknown as Record<string, unknown>,
          preprocessingLog: adapted.preprocessingLog,
          rawRowsSample: inspection.rawRows.slice(0, 25),
          attribution: UCI_ATTRIBUTION,
        })
        .returning();

      const stats = await ingestNormalizedRows(
        tx,
        biz.id,
        dsRow.id,
        'public_uci_retail_ii',
        adapted.normalizedRows,
      );
      return { created: dsRow, ingestStats: stats };
    });

    res.status(201).json({
      dataset: created,
      ingestStats,
      attribution: UCI_ATTRIBUTION,
      limitations: adapted.limitations,
      qualityReport: adapted.qualityReport,
    });
  } catch (err: any) {
    console.error('Load UCI error:', err);
    res.status(500).json({ error: err?.message || 'Failed to load UCI Online Retail II dataset.' });
  }
});

// ==========================================
// 5. ML TRAINING, EVALUATION & MONITORING
// ==========================================

apiRouter.post('/models/train', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, algorithm = 'xgboost', productId, forceActivate = false } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const validAlgorithms: ForecastAlgorithm[] = [
      'random_forest',
      'xgboost',
      'gradient_boosting',
      'time_series_regression',
      'seasonal_naive',
    ];
    if (!validAlgorithms.includes(algorithm)) {
      return res.status(400).json({ error: `Unsupported algorithm: ${algorithm}` });
    }

    const salesQuery = productId
      ? and(eq(sales.businessId, biz.id), eq(sales.productId, Number(productId)))
      : eq(sales.businessId, biz.id);

    const salesRows = await db.select().from(sales).where(salesQuery);
    const series = aggregateSalesToDailySeries(
      salesRows.map((s) => ({
        date: s.transactionDate,
        quantity: s.quantity,
        unitPrice: s.unitPrice,
        isPromotion: s.isPromotion,
      })),
    );

    if (series.length < 14) {
      return res.status(422).json({
        error: `Insufficient historical sales span (${series.length} days). At least 14 distinct days of historical sales are required to train and validate demand forecasting models.`,
      });
    }

    const existingModels = await db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.businessId, biz.id))
      .orderBy(desc(modelVersions.versionNumber));

    const currentActive = existingModels.find((m) => m.isActive);
    let existingActiveMae: number | null = null;
    if (currentActive) {
      const evals = await db
        .select()
        .from(modelEvaluations)
        .where(eq(modelEvaluations.modelVersionId, currentActive.id))
        .limit(1);
      existingActiveMae = evals[0]?.mae ?? null;
    }

    const trained = await runTrainForecastModel(series, algorithm, existingActiveMae);
    const nextVersion = (existingModels[0]?.versionNumber ?? 0) + 1;
    const shouldActivate =
      Boolean(forceActivate) || !currentActive || trained.passedCriteria;

    if (shouldActivate) {
      await db
        .update(modelVersions)
        .set({ isActive: false, status: 'archived' })
        .where(and(eq(modelVersions.businessId, biz.id), eq(modelVersions.isActive, true)));
    }

    const [modelRow] = await db
      .insert(modelVersions)
      .values({
        businessId: biz.id,
        modelName: `${trained.algorithm.replace(/_/g, ' ').toUpperCase()} (${trained.computeEngine === 'python_fastapi_ml' ? 'PYTHON' : 'TS'}) v${nextVersion}`,
        algorithm: trained.algorithm,
        versionNumber: nextVersion,
        status: shouldActivate ? 'active' : 'candidate',
        computeEngine: trained.computeEngine,
        trainingRecordCount: trained.trainingRecordCount,
        featureColumns: trained.featureColumns,
        hyperparameters: {
          validationMethod: trained.validationMethod,
          implementationName: trained.implementationName,
          requestedAlgorithm: trained.requestedAlgorithm || algorithm,
        },
        modelArtifact: trained.modelArtifact,
        isActive: shouldActivate,
        driftStatus: trained.driftStatus,
        driftScore: trained.driftScore,
        limitations: trained.limitations,
      })
      .returning();

    const [evalRow] = await db
      .insert(modelEvaluations)
      .values({
        businessId: biz.id,
        modelVersionId: modelRow.id,
        mae: trained.metrics.mae,
        rmse: trained.metrics.rmse,
        wape: trained.metrics.wape,
        r2: trained.metrics.r2,
        baselineMae: trained.baselineMetrics.mae,
        baselineRmse: trained.baselineMetrics.rmse,
        baselineWape: trained.baselineMetrics.wape,
        improvementOverBaselinePct: trained.improvementOverBaselinePct,
        trainCount: trained.trainCount,
        valCount: trained.valCount,
        testCount: trained.testCount,
        validationMethod: trained.validationMethod,
        passedCriteria: trained.passedCriteria,
        details: {
          implementationName: trained.implementationName,
          requestedAlgorithm: trained.requestedAlgorithm || algorithm,
          meanTrainingDemand: trained.meanTrainingDemand,
          meanRecentDemand: trained.meanRecentDemand,
          residualsStd: trained.residualsStd,
        },
      })
      .returning();

    res.status(201).json({
      model: modelRow,
      evaluation: evalRow,
      activated: shouldActivate,
      implementationName: trained.implementationName,
    });
  } catch (err: any) {
    console.error('Model train error:', err);
    res.status(400).json({ error: err?.message || 'Model training failed.' });
  }
});

apiRouter.get('/models/status', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;

    const [mlService, models] = await Promise.all([
      checkPythonMlServiceStatus(),
      db
        .select()
        .from(modelVersions)
        .where(eq(modelVersions.businessId, biz.id))
        .orderBy(desc(modelVersions.trainedAt)),
    ]);

    const pythonModels = mlService.reachable ? await fetchPythonModelsList() : null;
    const activeModel = models.find((m) => m.isActive) || null;
    res.json({ mlService, activeModel, totalVersions: models.length, models, pythonModels });
  } catch (err) {
    console.error('Model status error:', err);
    res.status(500).json({ error: 'Failed to load model status.' });
  }
});

apiRouter.get('/models/evaluation', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;

    const [models, evals] = await Promise.all([
      db
        .select()
        .from(modelVersions)
        .where(eq(modelVersions.businessId, biz.id))
        .orderBy(desc(modelVersions.versionNumber)),
      db
        .select()
        .from(modelEvaluations)
        .where(eq(modelEvaluations.businessId, biz.id))
        .orderBy(desc(modelEvaluations.evaluatedAt)),
    ]);

    const evalMap = new Map(evals.map((e) => [e.modelVersionId, e]));
    const combined = models.map((m) => ({
      ...m,
      evaluation: evalMap.get(m.id) || null,
    }));

    res.json({ evaluations: combined });
  } catch (err) {
    console.error('Model evaluation fetch error:', err);
    res.status(500).json({ error: 'Failed to load model evaluations.' });
  }
});

apiRouter.post('/models/:id/activate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const modelId = parsePositiveInt(req.params.id);
    if (!modelId) return res.status(400).json({ error: 'Valid model ID is required.' });
    const [target] = await db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.id, modelId))
      .limit(1);
    if (!target) return res.status(404).json({ error: 'Model version not found.' });

    const biz = await getOwnedBusiness(target.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    await db
      .update(modelVersions)
      .set({ isActive: false, status: 'archived' })
      .where(and(eq(modelVersions.businessId, biz.id), eq(modelVersions.isActive, true)));

    const [activated] = await db
      .update(modelVersions)
      .set({ isActive: true, status: 'active' })
      .where(eq(modelVersions.id, target.id))
      .returning();

    res.json({ model: activated });
  } catch (err) {
    console.error('Activate model error:', err);
    res.status(500).json({ error: 'Failed to activate model version.' });
  }
});

apiRouter.get('/models/:id/info', requireAuth, async (req: AuthRequest, res) => {
  try {
    const modelId = parsePositiveInt(req.params.id);
    if (!modelId) return res.status(400).json({ error: 'Valid model ID is required.' });

    const [target] = await db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.id, modelId))
      .limit(1);
    if (!target) return res.status(404).json({ error: 'Model version not found.' });

    const biz = await getOwnedBusiness(target.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    const [evalRow] = await db
      .select()
      .from(modelEvaluations)
      .where(eq(modelEvaluations.modelVersionId, target.id))
      .limit(1);

    const artifact = (target.modelArtifact || {}) as Record<string, unknown>;
    const pythonModelId =
      typeof artifact.pythonModelId === 'string' ? artifact.pythonModelId : null;
    const pythonInfo = pythonModelId ? await fetchPythonModelInfo(pythonModelId) : null;

    res.json({
      model: target,
      evaluation: evalRow || null,
      pythonModelId,
      pythonInfo,
    });
  } catch (err) {
    console.error('Model info error:', err);
    res.status(500).json({ error: 'Failed to load model information.' });
  }
});

apiRouter.post('/models/:id/evaluate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const modelId = parsePositiveInt(req.params.id);
    if (!modelId) return res.status(400).json({ error: 'Valid model ID is required.' });

    const [target] = await db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.id, modelId))
      .limit(1);
    if (!target) return res.status(404).json({ error: 'Model version not found.' });

    const biz = await getOwnedBusiness(target.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    const productId = parsePositiveInt(req.body?.productId);
    const salesRows = await db
      .select()
      .from(sales)
      .where(
        productId
          ? and(eq(sales.businessId, biz.id), eq(sales.productId, productId))
          : eq(sales.businessId, biz.id),
      );

    const series = aggregateSalesToDailySeries(
      salesRows.map((s) => ({
        date: s.transactionDate,
        quantity: s.quantity,
        unitPrice: s.unitPrice,
        isPromotion: s.isPromotion,
      })),
    );
    if (series.length < 14) {
      return res.status(422).json({
        error: `Insufficient historical observations (${series.length} days); minimum 14 days required for model evaluation.`,
      });
    }

    const result = await runEvaluateForecastModel(series, {
      id: target.id,
      algorithm: target.algorithm,
      modelName: target.modelName,
      computeEngine: target.computeEngine,
      hyperparameters: (target.hyperparameters || {}) as Record<string, unknown>,
      modelArtifact: (target.modelArtifact || {}) as Record<string, unknown>,
    });

    res.json({
      modelId: target.id,
      modelName: target.modelName,
      ...result,
    });
  } catch (err: any) {
    console.error('Model evaluate error:', err);
    res.status(400).json({ error: err?.message || 'Model evaluation failed.' });
  }
});

// ==========================================
// 6. DEMAND FORECASTING
// ==========================================

apiRouter.post('/forecast', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, productId, horizonType = 'daily' } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const validHorizons = ['daily', 'weekly', 'monthly'] as const;
    if (!validHorizons.includes(horizonType)) {
      return res.status(400).json({ error: 'horizonType must be daily, weekly, or monthly.' });
    }

    const activeModels = await db
      .select()
      .from(modelVersions)
      .where(and(eq(modelVersions.businessId, biz.id), eq(modelVersions.isActive, true)))
      .limit(1);

    if (!activeModels[0]) {
      return res.status(422).json({
        error: 'No trained active forecasting model exists for this business yet. Train a model first in Demand Forecasting or Model Monitoring.',
      });
    }
    const activeModel = activeModels[0];

    const pid = productId ? Number(productId) : null;
    let targetPrice = 0;
    if (pid) {
      const [prod] = await db
        .select()
        .from(products)
        .where(and(eq(products.id, pid), eq(products.businessId, biz.id)))
        .limit(1);
      if (!prod) return res.status(404).json({ error: 'Product not found.' });
      targetPrice = prod.currentPrice;
    }

    const salesRows = await db
      .select()
      .from(sales)
      .where(pid ? and(eq(sales.businessId, biz.id), eq(sales.productId, pid)) : eq(sales.businessId, biz.id));

    const series = aggregateSalesToDailySeries(
      salesRows.map((s) => ({
        date: s.transactionDate,
        quantity: s.quantity,
        unitPrice: s.unitPrice,
        isPromotion: s.isPromotion,
      })),
    );

    if (series.length < 10) {
      return res.status(422).json({
        error: `Insufficient historical observations (${series.length} days) for this selection; at least 10 days are required to generate a forecast.`,
      });
    }

    const positiveSales = salesRows.filter((s) => !s.isReturn && s.quantity > 0 && s.unitPrice > 0);
    const totalSalesUnits = positiveSales.reduce((acc, s) => acc + s.quantity, 0);
    const totalSalesRev = positiveSales.reduce((acc, s) => acc + s.totalRevenue, 0);
    const weightedAvgPrice =
      totalSalesUnits > 0 ? totalSalesRev / totalSalesUnits : series[series.length - 1].avgPrice;

    const effectivePrice = targetPrice > 0 ? targetPrice : weightedAvgPrice;
    const fcResult = await runGenerateForecast(
      series,
      {
        id: activeModel.id,
        algorithm: activeModel.algorithm,
        modelName: activeModel.modelName,
        computeEngine: activeModel.computeEngine,
        hyperparameters: (activeModel.hyperparameters || {}) as Record<string, unknown>,
        modelArtifact: (activeModel.modelArtifact || {}) as Record<string, unknown>,
      },
      horizonType,
      effectivePrice,
    );

    const points = fcResult.points;
    const futurePoints = points.filter((p) => p.isForecast);
    const totalPredictedDemand = Number(
      futurePoints.reduce((acc, p) => acc + p.predicted, 0).toFixed(2),
    );
    const expectedRevenue = Number((totalPredictedDemand * effectivePrice).toFixed(2));
    const horizonDays = horizonType === 'daily' ? 14 : horizonType === 'weekly' ? 28 : 60;

    const mergedLimitations = [activeModel.limitations, fcResult.fallbackReason]
      .filter((x): x is string => Boolean(x && x.trim()))
      .join(' ') || null;

    const [saved] = await db
      .insert(forecasts)
      .values({
        businessId: biz.id,
        productId: pid,
        modelVersionId: activeModel.id,
        horizonType,
        horizonDays,
        forecastPoints: points,
        totalPredictedDemand,
        expectedRevenue,
        confidenceLevel: '90% Empirical Residual Interval',
        computeEngine: fcResult.computeEngine,
        modelLabel: fcResult.modelLabel,
        limitations: mergedLimitations,
      })
      .returning();

    res.status(201).json({
      forecast: saved,
      model: activeModel,
      computeEngine: fcResult.computeEngine,
      modelLabel: fcResult.modelLabel,
      fallbackUsed: fcResult.fallbackUsed,
    });
  } catch (err: any) {
    console.error('Forecast generation error:', err);
    res.status(500).json({ error: err?.message || 'Forecast generation failed.' });
  }
});

apiRouter.get('/forecast/:productId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const pid = req.params.productId === 'all' ? null : parsePositiveInt(req.params.productId);

    const rows = await db
      .select()
      .from(forecasts)
      .where(
        pid
          ? and(eq(forecasts.businessId, biz.id), eq(forecasts.productId, pid))
          : eq(forecasts.businessId, biz.id),
      )
      .orderBy(desc(forecasts.generatedAt))
      .limit(10);

    res.json({ forecasts: rows });
  } catch (err) {
    console.error('Get forecasts error:', err);
    res.status(500).json({ error: 'Failed to load forecasts.' });
  }
});

// ==========================================
// 7. DYNAMIC PRICING OPTIMIZATION & SIMULATION
// ==========================================

apiRouter.post('/pricing/optimize', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      businessId,
      productId,
      objective = 'maximize_profit',
      horizonDays = 14,
      includeGeminiExplanation = true,
    } = req.body || {};

    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const pid = parsePositiveInt(productId);
    if (!pid) return res.status(400).json({ error: 'Valid productId is required.' });

    const [prod] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, pid), eq(products.businessId, biz.id)))
      .limit(1);
    if (!prod) return res.status(404).json({ error: 'Product not found.' });

    const [salesRows, compRows, activeModels] = await Promise.all([
      db
        .select()
        .from(sales)
        .where(and(eq(sales.businessId, biz.id), eq(sales.productId, prod.id))),
      db
        .select()
        .from(competitorPrices)
        .where(and(eq(competitorPrices.businessId, biz.id), eq(competitorPrices.productId, prod.id))),
      db
        .select()
        .from(modelVersions)
        .where(and(eq(modelVersions.businessId, biz.id), eq(modelVersions.isActive, true)))
        .limit(1),
    ]);

    const positiveSales = salesRows.filter((s) => !s.isReturn && s.quantity > 0 && s.unitPrice > 0);
    // Aggregate daily price-demand points for cleaner elasticity estimation
    const dailySeries = aggregateSalesToDailySeries(
      positiveSales.map((s) => ({
        date: s.transactionDate,
        quantity: s.quantity,
        unitPrice: s.unitPrice,
        isPromotion: s.isPromotion,
      })),
    );
    const priceDemandPoints = dailySeries
      .filter((d) => d.quantity > 0 && d.avgPrice > 0)
      .map((d) => ({ price: d.avgPrice, quantity: d.quantity }));

    const avgDailyDemand =
      dailySeries.length > 0
        ? dailySeries.reduce((a, b) => a + b.quantity, 0) / dailySeries.length
        : 1;

    const optResult = await runPriceOptimization({
      currentPrice: prod.currentPrice,
      procurementCost: prod.procurementCost,
      deliveryCost: prod.deliveryCost,
      marketingCost: prod.marketingCost,
      warehousingCost: prod.warehousingCost,
      platformCommissionPct: prod.platformCommissionPct,
      otherExpenses: prod.otherExpenses,
      currentInventory: prod.currentInventory,
      avgDailyDemand,
      horizonDays: Math.max(1, Number(horizonDays)),
      minSellingPrice: biz.minSellingPrice,
      maxSellingPrice: biz.maxSellingPrice,
      targetProfitMarginPct: biz.targetProfitMargin,
      maxDiscountPct: biz.maxDiscountPct,
      competitorPrices: compRows.map((c) => c.competitorPrice),
      objective: objective as PricingObjective,
      priceDemandPoints,
    });

    let aiSummary: string | null = null;
    if (includeGeminiExplanation && optResult.recommendedPrice !== null) {
      const gemini = await generateVerifiedBusinessExplanation({
        topic: 'pricing_recommendation',
        currency: biz.currency,
        businessName: biz.name,
        verifiedMetrics: {
          productName: prod.name,
          sku: prod.sku,
          objective,
          currentPrice: optResult.currentPrice,
          recommendedPrice: optResult.recommendedPrice,
          expectedDemand: optResult.expectedDemand,
          expectedRevenue: optResult.expectedRevenue,
          expectedContributionProfit: optResult.expectedContributionProfit,
          expectedMarginPct: optResult.expectedMarginPct,
          elasticity: optResult.elasticity,
          pricingMethod: optResult.pricingMethod,
          dataLimitations: optResult.dataLimitations,
        },
      });
      if (gemini.usedGemini) aiSummary = gemini.explanation;
    }

    const [saved] = await db
      .insert(pricingRecommendations)
      .values({
        businessId: biz.id,
        productId: prod.id,
        modelVersionId: activeModels[0]?.id ?? null,
        objective,
        currentPrice: optResult.currentPrice,
        recommendedPrice: optResult.recommendedPrice,
        expectedDemand: optResult.expectedDemand,
        expectedRevenue: optResult.expectedRevenue,
        expectedContributionProfit: optResult.expectedContributionProfit,
        expectedMarginPct: optResult.expectedMarginPct,
        priceElasticity: optResult.elasticity.elasticity,
        elasticityStdError: optResult.elasticity.stdError,
        elasticityR2: optResult.elasticity.r2,
        elasticityReliable: optResult.elasticity.reliable,
        pricingMethod: optResult.pricingMethod,
        influencingFactors: optResult.influencingFactors,
        constraintsApplied: {
          ...optResult.constraintsApplied,
          reliability: optResult.reliability,
          candidateComparisons: optResult.candidateComparisons,
        },
        explanation: optResult.explanation,
        aiSummary,
        dataLimitations: optResult.dataLimitations,
        uncertaintyRange: optResult.uncertaintyRange,
        approvalStatus: 'pending',
      })
      .returning();

    res.status(201).json({
      recommendation: saved,
      elasticity: optResult.elasticity,
      reliability: optResult.reliability,
      candidateComparisons: optResult.candidateComparisons,
    });
  } catch (err: any) {
    console.error('Pricing optimization error:', err);
    res.status(500).json({ error: err?.message || 'Pricing optimization failed.' });
  }
});

apiRouter.get('/pricing/recommendations', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const rows = await db
      .select()
      .from(pricingRecommendations)
      .where(eq(pricingRecommendations.businessId, biz.id))
      .orderBy(desc(pricingRecommendations.createdAt))
      .limit(50);
    res.json({ recommendations: rows });
  } catch (err) {
    console.error('Get recommendations error:', err);
    res.status(500).json({ error: 'Failed to load pricing recommendations.' });
  }
});

apiRouter.post('/pricing/recommendations/:id/decision', requireAuth, async (req: AuthRequest, res) => {
  try {
    const recId = parsePositiveInt(req.params.id);
    if (!recId) return res.status(400).json({ error: 'Valid recommendation ID is required.' });
    const { decision } = req.body || {};
    if (decision !== 'approved' && decision !== 'rejected') {
      return res.status(400).json({ error: 'Decision must be "approved" or "rejected".' });
    }

    const [rec] = await db
      .select()
      .from(pricingRecommendations)
      .where(eq(pricingRecommendations.id, recId))
      .limit(1);
    if (!rec) return res.status(404).json({ error: 'Recommendation not found.' });

    const biz = await getOwnedBusiness(rec.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    if (decision === 'approved' && (rec.recommendedPrice === null || rec.recommendedPrice <= 0)) {
      return res.status(422).json({ error: 'Cannot approve a recommendation without a valid recommended price.' });
    }

    const [updatedRec] = await db
      .update(pricingRecommendations)
      .set({
        approvalStatus: decision,
        approvedAt: decision === 'approved' ? new Date() : null,
      })
      .where(eq(pricingRecommendations.id, rec.id))
      .returning();

    let updatedProduct = null;
    if (decision === 'approved' && rec.recommendedPrice !== null) {
      const [p] = await db
        .update(products)
        .set({ currentPrice: rec.recommendedPrice, updatedAt: new Date() })
        .where(eq(products.id, rec.productId))
        .returning();
      updatedProduct = p;
    }

    res.json({ recommendation: updatedRec, updatedProduct });
  } catch (err) {
    console.error('Recommendation decision error:', err);
    res.status(500).json({ error: 'Failed to record pricing decision.' });
  }
});

apiRouter.post('/pricing/simulate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      businessId,
      productId,
      name = 'Scenario Comparison',
      proposedPrice,
      discountPct = 0,
      procurementCost,
      marketingCost,
      deliveryCost,
      inventoryAvailable,
      alternativePrice,
      alternativeDiscountPct = 0,
      horizonDays = 14,
      saveScenario = true,
    } = req.body || {};

    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const pid = parsePositiveInt(productId);
    if (!pid) return res.status(400).json({ error: 'Valid productId is required.' });

    const [prod] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, pid), eq(products.businessId, biz.id)))
      .limit(1);
    if (!prod) return res.status(404).json({ error: 'Product not found.' });

    const salesRows = await db
      .select()
      .from(sales)
      .where(and(eq(sales.businessId, biz.id), eq(sales.productId, prod.id)));

    const dailySeries = aggregateSalesToDailySeries(
      salesRows
        .filter((s) => !s.isReturn && s.quantity > 0)
        .map((s) => ({
          date: s.transactionDate,
          quantity: s.quantity,
          unitPrice: s.unitPrice,
          isPromotion: s.isPromotion,
        })),
    );

    const elasticity = estimateLogLogElasticity(
      dailySeries.filter((d) => d.quantity > 0).map((d) => ({ price: d.avgPrice, quantity: d.quantity })),
    );

    const baseDaily =
      dailySeries.length > 0
        ? dailySeries.reduce((a, b) => a + b.quantity, 0) / dailySeries.length
        : 1;
    const baseUnits = baseDaily * Math.max(1, Number(horizonDays));

    const evalScenario = (
      priceInput: number,
      discPct: number,
      procCost: number | null,
      mktCost: number,
      delivCost: number,
      invCap: number | null,
    ) => {
      const effectivePrice = Number((priceInput * (1 - discPct / 100)).toFixed(2));
      const rawPredictedUnits =
        elasticity.reliable && elasticity.elasticity !== null && prod.currentPrice > 0
          ? baseUnits * Math.pow(effectivePrice / prod.currentPrice, elasticity.elasticity)
          : baseUnits;
      const units = invCap !== null ? Math.min(rawPredictedUnits, invCap) : rawPredictedUnits;
      const revenue = effectivePrice * units;
      const { unitVariableCost, hasProcurementCost } = computeVariableCostPerUnit({
        procurementCost: procCost,
        deliveryCost: delivCost,
        marketingCost: mktCost,
        warehousingCost: prod.warehousingCost,
        platformCommissionPct: prod.platformCommissionPct,
        otherExpenses: prod.otherExpenses,
        sellingPrice: effectivePrice,
      });
      const contributionProfit = hasProcurementCost ? (effectivePrice - unitVariableCost) * units : null;
      const marginPct =
        contributionProfit !== null && revenue > 0 ? (contributionProfit / revenue) * 100 : null;
      const stockImpact =
        invCap !== null ? Math.max(0, Math.round(invCap - units)) : null;

      return {
        effectivePrice,
        predictedUnits: Number(units.toFixed(1)),
        estimatedRevenue: Number(revenue.toFixed(2)),
        estimatedContributionProfit:
          contributionProfit !== null ? Number(contributionProfit.toFixed(2)) : null,
        marginPct: marginPct !== null ? Number(marginPct.toFixed(2)) : null,
        remainingInventoryEstimate: stockImpact,
        inventoryConstrained: invCap !== null && rawPredictedUnits > invCap,
        isEstimate: true,
      };
    };

    const currentMetrics = evalScenario(
      prod.currentPrice,
      0,
      prod.procurementCost,
      prod.marketingCost,
      prod.deliveryCost,
      prod.currentInventory,
    );

    const propProc =
      procurementCost !== undefined && procurementCost !== '' && procurementCost !== null
        ? Number(procurementCost)
        : prod.procurementCost;
    const propMkt = marketingCost !== undefined ? Number(marketingCost) : prod.marketingCost;
    const propDeliv = deliveryCost !== undefined ? Number(deliveryCost) : prod.deliveryCost;
    const propInv =
      inventoryAvailable !== undefined && inventoryAvailable !== '' && inventoryAvailable !== null
        ? Number(inventoryAvailable)
        : prod.currentInventory;

    const proposedMetrics = evalScenario(
      Number(proposedPrice ?? prod.currentPrice),
      Number(discountPct ?? 0),
      propProc,
      propMkt,
      propDeliv,
      propInv,
    );

    const alternativeMetrics = evalScenario(
      Number(alternativePrice ?? prod.currentPrice * 1.05),
      Number(alternativeDiscountPct ?? 0),
      propProc,
      propMkt,
      propDeliv,
      propInv,
    );

    let savedScenario = null;
    if (saveScenario) {
      const [row] = await db
        .insert(simulationScenarios)
        .values({
          businessId: biz.id,
          productId: prod.id,
          name: String(name),
          inputs: {
            proposedPrice,
            discountPct,
            procurementCost: propProc,
            marketingCost: propMkt,
            deliveryCost: propDeliv,
            inventoryAvailable: propInv,
            horizonDays,
          },
          currentMetrics,
          proposedMetrics,
          alternativeMetrics,
        })
        .returning();
      savedScenario = row;
    }

    res.json({
      scenario: savedScenario,
      currentMetrics,
      proposedMetrics,
      alternativeMetrics,
      elasticity,
      demandModelNotice: elasticity.reliable
        ? `Using estimated log-log price elasticity (${elasticity.elasticity}) from historical variation.`
        : `Price elasticity could not be reliably estimated (${elasticity.reason}). Simulated units reflect historical baseline velocity (${baseUnits.toFixed(1)} units / ${horizonDays}d) without unverified demand lift.`,
    });
  } catch (err: any) {
    console.error('Pricing simulate error:', err);
    res.status(500).json({ error: err?.message || 'Simulation failed.' });
  }
});

apiRouter.get('/pricing/simulations', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const rows = await db
      .select()
      .from(simulationScenarios)
      .where(eq(simulationScenarios.businessId, biz.id))
      .orderBy(desc(simulationScenarios.createdAt))
      .limit(20);
    res.json({ simulations: rows });
  } catch (err) {
    console.error('Get simulations error:', err);
    res.status(500).json({ error: 'Failed to load simulations.' });
  }
});

// ==========================================
// 8. COMPETITOR INTELLIGENCE
// ==========================================

apiRouter.get('/competitors', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const [compRows, priceRows, prodRows] = await Promise.all([
      db.select().from(competitors).where(eq(competitors.businessId, biz.id)),
      db
        .select()
        .from(competitorPrices)
        .where(eq(competitorPrices.businessId, biz.id))
        .orderBy(desc(competitorPrices.observedAt)),
      db.select().from(products).where(eq(products.businessId, biz.id)),
    ]);

    const compMap = new Map(compRows.map((c) => [c.id, c]));
    const prodMap = new Map(prodRows.map((p) => [p.id, p]));

    const comparisons = priceRows.map((cp) => {
      const comp = compMap.get(cp.competitorId);
      const prod = prodMap.get(cp.productId);
      const ourPrice = prod?.currentPrice ?? 0;
      const diff = ourPrice - cp.competitorPrice;
      const diffPct =
        cp.competitorPrice > 0 ? Number(((diff / cp.competitorPrice) * 100).toFixed(2)) : 0;
      const positioning =
        Math.abs(diffPct) <= 3
          ? 'At Market Parity'
          : diff > 0
            ? 'Premium Priced'
            : 'Undercutting Competitor';

      return {
        id: cp.id,
        competitorId: cp.competitorId,
        competitorName: comp?.name || 'Unknown',
        sourceType: comp?.sourceType || 'manual',
        productId: cp.productId,
        productName: prod?.name || 'Unknown',
        sku: prod?.sku || '',
        ourPrice,
        competitorPrice: cp.competitorPrice,
        priceDiff: Number(diff.toFixed(2)),
        priceDiffPct: diffPct,
        positioning,
        currency: cp.currency,
        sourceLabel: cp.sourceLabel,
        observedAt: cp.observedAt,
      };
    });

    res.json({ competitors: compRows, comparisons });
  } catch (err) {
    console.error('Get competitors error:', err);
    res.status(500).json({ error: 'Failed to load competitor intelligence.' });
  }
});

apiRouter.post('/competitors', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      businessId,
      competitorName,
      productId,
      competitorPrice,
      sourceLabel = 'Manual entry',
      sourceType = 'manual',
      sourceUrl,
    } = req.body || {};

    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const pid = parsePositiveInt(productId);
    const price = Number(competitorPrice);
    if (!competitorName || !pid || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({
        error: 'Competitor name, valid productId, and positive competitor price are required.',
      });
    }

    const [prod] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, pid), eq(products.businessId, biz.id)))
      .limit(1);
    if (!prod) return res.status(404).json({ error: 'Product not found.' });

    const existingComp = await db
      .select()
      .from(competitors)
      .where(
        and(
          eq(competitors.businessId, biz.id),
          eq(competitors.name, String(competitorName).trim()),
        ),
      )
      .limit(1);

    let comp = existingComp[0];
    if (!comp) {
      const [insertedComp] = await db
        .insert(competitors)
        .values({
          businessId: biz.id,
          name: String(competitorName).trim(),
          sourceType,
          sourceUrl: sourceUrl || null,
        })
        .returning();
      comp = insertedComp;
    }

    const [cp] = await db
      .insert(competitorPrices)
      .values({
        businessId: biz.id,
        competitorId: comp.id,
        productId: prod.id,
        competitorPrice: price,
        currency: biz.currency,
        sourceLabel: String(sourceLabel),
      })
      .returning();

    res.status(201).json({ competitor: comp, competitorPrice: cp });
  } catch (err) {
    console.error('Create competitor price error:', err);
    res.status(500).json({ error: 'Failed to save competitor price.' });
  }
});

apiRouter.post('/competitors/import', requireAuth, handleDatasetFileUpload, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.body?.businessId);
    if (!biz) return;
    if (!req.file) return res.status(400).json({ error: 'CSV or XLSX file is required.' });
    if (!req.file.buffer || req.file.size === 0) {
      return res.status(400).json({ error: `Selected file "${req.file.originalname}" is empty (0 bytes).` });
    }

    const { rows } = parseUploadedBuffer(req.file.buffer, req.file.originalname);
    const prodRows = await db.select().from(products).where(eq(products.businessId, biz.id));
    const prodBySku = new Map(prodRows.map((p) => [p.sku.toLowerCase(), p]));

    let imported = 0;
    for (const r of rows) {
      const compName = String(r.competitor || r.Competitor || r.competitor_name || '').trim();
      const sku = String(r.sku || r.SKU || r.product_id || r.StockCode || '').trim().toLowerCase();
      const price = parseNumeric(r.price || r.Price || r.competitor_price);
      const prod = prodBySku.get(sku);
      if (!compName || !prod || price === null || price <= 0) continue;

      let [comp] = await db
        .select()
        .from(competitors)
        .where(and(eq(competitors.businessId, biz.id), eq(competitors.name, compName)))
        .limit(1);
      if (!comp) {
        [comp] = await db
          .insert(competitors)
          .values({
            businessId: biz.id,
            name: compName,
            sourceType: 'csv_import',
          })
          .returning();
      }
      await db.insert(competitorPrices).values({
        businessId: biz.id,
        competitorId: comp.id,
        productId: prod.id,
        competitorPrice: price,
        currency: biz.currency,
        sourceLabel: `Imported from ${req.file.originalname}`,
      });
      imported++;
    }

    res.json({ imported });
  } catch (err: any) {
    console.error('Competitor import error:', err);
    res.status(400).json({ error: err?.message || 'Competitor import failed.' });
  }
});

apiRouter.post('/competitors/sync-external', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, endpointUrl, competitorName, apiKeyHeaderName, apiKeyToken } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;
    if (!endpointUrl || !competitorName) {
      return res.status(400).json({ error: 'Authorized endpoint URL and competitor name are required.' });
    }

    const safeUrl = await assertSafeExternalUrl(String(endpointUrl));
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKeyHeaderName && apiKeyToken) {
      headers[String(apiKeyHeaderName)] = String(apiKeyToken);
    }

    const resp = await fetch(safeUrl.toString(), {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      return res.status(502).json({
        error: `External authorized pricing API returned HTTP ${resp.status}.`,
      });
    }

    const payload = (await resp.json()) as any;
    const items = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];
    const prodRows = await db.select().from(products).where(eq(products.businessId, biz.id));
    const prodBySku = new Map(prodRows.map((p) => [p.sku.toLowerCase(), p]));

    let [comp] = await db
      .select()
      .from(competitors)
      .where(and(eq(competitors.businessId, biz.id), eq(competitors.name, String(competitorName).trim())))
      .limit(1);
    if (!comp) {
      [comp] = await db
        .insert(competitors)
        .values({
          businessId: biz.id,
          name: String(competitorName).trim(),
          sourceType: 'authorized_api',
          sourceUrl: safeUrl.origin,
        })
        .returning();
    }

    let synced = 0;
    for (const item of items) {
      const sku = String(item.sku || item.product_id || '').trim().toLowerCase();
      const price = Number(item.price ?? item.unit_price);
      const prod = prodBySku.get(sku);
      if (prod && Number.isFinite(price) && price > 0) {
        await db.insert(competitorPrices).values({
          businessId: biz.id,
          competitorId: comp.id,
          productId: prod.id,
          competitorPrice: price,
          currency: biz.currency,
          sourceLabel: `Authorized API: ${safeUrl.hostname}`,
        });
        synced++;
      }
    }

    res.json({ synced, source: safeUrl.hostname });
  } catch (err: any) {
    console.error('External competitor sync error:', err);
    res.status(400).json({ error: err?.message || 'External pricing sync failed.' });
  }
});

// ==========================================
// 9. CUSTOMER INTELLIGENCE (K-MEANS RFM)
// ==========================================

apiRouter.get('/customers/segments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;

    const [custRows, salesRows] = await Promise.all([
      db.select().from(customers).where(eq(customers.businessId, biz.id)),
      db.select().from(sales).where(eq(sales.businessId, biz.id)),
    ]);

    const rfmMap = new Map<
      number,
      { lastDate: Date; invoices: Set<string>; txCount: number; monetary: number }
    >();
    let maxSaleTime = 0;

    for (const s of salesRows) {
      if (!s.customerId || s.isReturn || s.quantity <= 0) continue;
      const t = s.transactionDate.getTime();
      if (t > maxSaleTime) maxSaleTime = t;

      const cur = rfmMap.get(s.customerId) || {
        lastDate: s.transactionDate,
        invoices: new Set<string>(),
        txCount: 0,
        monetary: 0,
      };
      if (s.transactionDate > cur.lastDate) cur.lastDate = s.transactionDate;
      if (s.invoiceNo) cur.invoices.add(s.invoiceNo);
      cur.txCount++;
      cur.monetary += s.totalRevenue;
      rfmMap.set(s.customerId, cur);
    }

    const rfmInputs = custRows
      .filter((c) => rfmMap.has(c.id))
      .map((c) => {
        const stat = rfmMap.get(c.id)!;
        const recencyDays = Math.max(
          0,
          Math.round((maxSaleTime - stat.lastDate.getTime()) / 86400000),
        );
        const frequency = stat.invoices.size > 0 ? stat.invoices.size : stat.txCount;
        return {
          customerId: c.id,
          externalCustomerId: c.externalCustomerId,
          recencyDays,
          frequency,
          monetary: Number(stat.monetary.toFixed(2)),
        };
      });

    const { clustered, insufficientDataReason } = await runCustomerSegmentation(rfmInputs);
    if (insufficientDataReason) {
      return res.json({
        segments: [],
        customers: [],
        insufficientDataReason,
      });
    }

    // Persist calculated RFM & clusters back to PostgreSQL
    for (const c of clustered) {
      await db
        .update(customers)
        .set({
          rfmRecencyDays: c.recencyDays,
          rfmFrequency: c.frequency,
          rfmMonetary: c.monetary,
          segment: c.segment,
          clusterIndex: c.clusterIndex,
        })
        .where(eq(customers.id, c.customerId));
    }

    const summaryMap = new Map<
      string,
      {
        segment: string;
        count: number;
        totalRevenue: number;
        avgRecencyDays: number;
        avgFrequency: number;
      }
    >();

    for (const c of clustered) {
      const cur = summaryMap.get(c.segment) || {
        segment: c.segment,
        count: 0,
        totalRevenue: 0,
        avgRecencyDays: 0,
        avgFrequency: 0,
      };
      cur.count++;
      cur.totalRevenue += c.monetary;
      cur.avgRecencyDays += c.recencyDays;
      cur.avgFrequency += c.frequency;
      summaryMap.set(c.segment, cur);
    }

    const totalRevAll = clustered.reduce((a, c) => a + c.monetary, 0);
    const segments = Array.from(summaryMap.values()).map((s) => ({
      segment: s.segment,
      customerCount: s.count,
      revenueContribution: Number(s.totalRevenue.toFixed(2)),
      revenueSharePct: totalRevAll > 0 ? Number(((s.totalRevenue / totalRevAll) * 100).toFixed(1)) : 0,
      avgRecencyDays: Number((s.avgRecencyDays / s.count).toFixed(1)),
      avgFrequency: Number((s.avgFrequency / s.count).toFixed(1)),
      avgMonetaryValue: Number((s.totalRevenue / s.count).toFixed(2)),
    }));

    res.json({
      segments,
      customers: clustered,
      algorithmImplementation: 'Deterministic K-Means++ (Z-score standardized RFM)',
      insufficientDataReason: null,
    });
  } catch (err) {
    console.error('Customer segmentation error:', err);
    res.status(500).json({ error: 'Customer segmentation failed.' });
  }
});

// ==========================================
// 10. PROMOTIONS & DISCOUNT OPTIMIZATION
// ==========================================

apiRouter.post('/promotions/simulate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const {
      businessId,
      productId,
      name = 'Discount Scenario',
      discountPct = 10,
      currentPrice,
      procurementCost,
      operationalExpenses = 0,
      expectedBaselineUnits,
      horizonDays = 14,
      saveScenario = true,
    } = req.body || {};

    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const pid = parsePositiveInt(productId);
    if (!pid) return res.status(400).json({ error: 'Valid productId is required.' });

    const [prod] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, pid), eq(products.businessId, biz.id)))
      .limit(1);
    if (!prod) return res.status(404).json({ error: 'Product not found.' });

    const salesRows = await db
      .select()
      .from(sales)
      .where(and(eq(sales.businessId, biz.id), eq(sales.productId, prod.id)));

    const dailySeries = aggregateSalesToDailySeries(
      salesRows
        .filter((s) => !s.isReturn && s.quantity > 0)
        .map((s) => ({
          date: s.transactionDate,
          quantity: s.quantity,
          unitPrice: s.unitPrice,
          isPromotion: s.isPromotion,
        })),
    );
    const elasticity = estimateLogLogElasticity(
      dailySeries.filter((d) => d.quantity > 0).map((d) => ({ price: d.avgPrice, quantity: d.quantity })),
    );

    const origPrice = Number(currentPrice ?? prod.currentPrice);
    const procCost =
      procurementCost !== undefined && procurementCost !== null && procurementCost !== ''
        ? Number(procurementCost)
        : prod.procurementCost;
    const opsPerUnit = Number(
      operationalExpenses ??
        prod.deliveryCost + prod.marketingCost + prod.warehousingCost + prod.otherExpenses,
    );
    const disc = Math.max(0, Math.min(90, Number(discountPct)));
    const discountedPrice = Number((origPrice * (1 - disc / 100)).toFixed(2));

    const histBaselineUnits =
      expectedBaselineUnits !== undefined && expectedBaselineUnits !== ''
        ? Number(expectedBaselineUnits)
        : dailySeries.length > 0
          ? (dailySeries.reduce((a, b) => a + b.quantity, 0) / dailySeries.length) * Number(horizonDays)
          : 10;

    // Never assume discounts automatically increase demand unless verified elasticity exists
    const expectedUnits =
      elasticity.reliable && elasticity.elasticity !== null && origPrice > 0
        ? Number((histBaselineUnits * Math.pow(discountedPrice / origPrice, elasticity.elasticity)).toFixed(1))
        : Number(histBaselineUnits.toFixed(1));

    const demandLiftPct =
      histBaselineUnits > 0
        ? Number((((expectedUnits - histBaselineUnits) / histBaselineUnits) * 100).toFixed(2))
        : 0;

    const expectedRevenue = Number((discountedPrice * expectedUnits).toFixed(2));
    const hasCost = procCost !== null && procCost !== undefined;
    const commissionPerUnit = (prod.platformCommissionPct / 100) * discountedPrice;
    const unitCost = (procCost ?? 0) + opsPerUnit + commissionPerUnit;
    const unitContribution = discountedPrice - unitCost;

    const expectedContributionProfit = hasCost
      ? Number((unitContribution * expectedUnits).toFixed(2))
      : null;
    const expectedMarginPct =
      hasCost && expectedRevenue > 0
        ? Number(((expectedContributionProfit! / expectedRevenue) * 100).toFixed(2))
        : null;

    // Break-even units required to match baseline contribution profit
    const baselineUnitContribution =
      origPrice - ((procCost ?? 0) + opsPerUnit + (prod.platformCommissionPct / 100) * origPrice);
    const baselineProfit = baselineUnitContribution * histBaselineUnits;
    const breakEvenUnits =
      hasCost && unitContribution > 0
        ? Number((baselineProfit / unitContribution).toFixed(1))
        : null;

    // Multi-discount comparison ladder (0%, 5%, 10%, 15%, 20%, 25%)
    const comparisons = [0, 5, 10, 15, 20, 25].map((d) => {
      const p = Number((origPrice * (1 - d / 100)).toFixed(2));
      const u =
        elasticity.reliable && elasticity.elasticity !== null && origPrice > 0
          ? Number((histBaselineUnits * Math.pow(p / origPrice, elasticity.elasticity)).toFixed(1))
          : Number(histBaselineUnits.toFixed(1));
      const rev = Number((p * u).toFixed(2));
      const prof = hasCost
        ? Number(((p - ((procCost ?? 0) + opsPerUnit + (prod.platformCommissionPct / 100) * p)) * u).toFixed(2))
        : null;
      return {
        discountPct: d,
        discountedPrice: p,
        expectedUnits: u,
        expectedRevenue: rev,
        expectedProfit: prof,
      };
    });

    if (saveScenario) {
      await db.insert(promotions).values({
        businessId: biz.id,
        productId: prod.id,
        name: String(name),
        discountPct: disc,
        expectedDemandLiftPct: demandLiftPct,
        expectedUnits,
        expectedRevenue,
        expectedContributionProfit,
        expectedMarginPct,
        breakEvenUnits,
        status: 'simulated',
      });
    }

    res.json({
      simulation: {
        originalPrice: origPrice,
        discountedPrice,
        discountPct: disc,
        expectedUnits,
        demandLiftPct,
        expectedRevenue,
        expectedContributionProfit,
        expectedMarginPct,
        breakEvenUnits,
        unprofitableWarning: hasCost && unitContribution <= 0,
        elasticityUsed: elasticity.reliable,
        elasticityNotice: elasticity.reliable
          ? `Demand lift estimated via verified log-log elasticity (${elasticity.elasticity}).`
          : `Insufficient evidence of price-demand response (${elasticity.reason}). Expected units remain at baseline (${histBaselineUnits.toFixed(1)}) without assuming automatic discount lift.`,
      },
      comparisons,
    });
  } catch (err) {
    console.error('Promotion simulate error:', err);
    res.status(500).json({ error: 'Promotion simulation failed.' });
  }
});

apiRouter.get('/promotions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const rows = await db
      .select()
      .from(promotions)
      .where(eq(promotions.businessId, biz.id))
      .orderBy(desc(promotions.createdAt))
      .limit(20);
    res.json({ promotions: rows });
  } catch (err) {
    console.error('Get promotions error:', err);
    res.status(500).json({ error: 'Failed to load promotion scenarios.' });
  }
});

// ==========================================
// 11. INVENTORY & REAL-TIME SYNC
// ==========================================

apiRouter.get('/inventory', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const [analytics, movements] = await Promise.all([
      computeInventoryAnalytics(biz.id),
      db
        .select()
        .from(inventoryMovements)
        .where(eq(inventoryMovements.businessId, biz.id))
        .orderBy(desc(inventoryMovements.occurredAt))
        .limit(30),
    ]);
    res.json({ ...analytics, movements });
  } catch (err) {
    console.error('Inventory get error:', err);
    res.status(500).json({ error: 'Failed to load inventory analytics.' });
  }
});

apiRouter.post('/inventory/reorder', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, productId, quantity, movementType = 'restock', notes = '' } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const pid = parsePositiveInt(productId);
    const qty = Math.round(Number(quantity));
    if (!pid || !Number.isFinite(qty) || qty === 0) {
      return res.status(400).json({ error: 'Valid productId and non-zero quantity are required.' });
    }

    const [prod] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, pid), eq(products.businessId, biz.id)))
      .limit(1);
    if (!prod) return res.status(404).json({ error: 'Product not found.' });

    const currentStock = prod.currentInventory ?? 0;
    const newStock = Math.max(0, currentStock + qty);

    const [updated] = await db
      .update(products)
      .set({ currentInventory: newStock, updatedAt: new Date() })
      .where(eq(products.id, prod.id))
      .returning();

    const [movement] = await db
      .insert(inventoryMovements)
      .values({
        businessId: biz.id,
        productId: prod.id,
        movementType,
        quantityDelta: qty,
        stockAfter: newStock,
        notes: String(notes || (qty > 0 ? 'Manual restock order' : 'Stock adjustment')),
      })
      .returning();

    res.status(201).json({ product: updated, movement });
  } catch (err) {
    console.error('Inventory reorder error:', err);
    res.status(500).json({ error: 'Failed to record inventory movement.' });
  }
});

// Real-time external POS/Inventory integration endpoint
apiRouter.post('/integrations/sync-sales', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, events } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;
    if (!Array.isArray(events) || events.length === 0) {
      return res.status(400).json({ error: 'Array of sales/inventory events is required.' });
    }

    const prodRows = await db.select().from(products).where(eq(products.businessId, biz.id));
    const prodBySku = new Map(prodRows.map((p) => [p.sku.toLowerCase(), p]));
    let processed = 0;

    for (const ev of events) {
      const sku = String(ev.sku || '').trim().toLowerCase();
      const prod = prodBySku.get(sku);
      if (!prod) continue;
      const qty = Math.round(Number(ev.quantity ?? 0));
      const price = Number(ev.unitPrice ?? prod.currentPrice);
      if (!Number.isFinite(price) || price <= 0 || qty === 0) continue;

      await db.insert(sales).values({
        businessId: biz.id,
        productId: prod.id,
        invoiceNo: ev.invoiceNo ? String(ev.invoiceNo) : `SYNC-${Date.now()}`,
        transactionDate: ev.transactionDate ? new Date(ev.transactionDate) : new Date(),
        unitPrice: price,
        quantity: qty,
        totalRevenue: Number((price * qty).toFixed(2)),
        channel: String(ev.channel || 'External POS Sync'),
        isReturn: qty < 0,
      });

      if (prod.currentInventory !== null) {
        const nextInv = Math.max(0, prod.currentInventory - qty);
        await db
          .update(products)
          .set({ currentInventory: nextInv, updatedAt: new Date() })
          .where(eq(products.id, prod.id));
        await db.insert(inventoryMovements).values({
          businessId: biz.id,
          productId: prod.id,
          movementType: qty > 0 ? 'sale' : 'return',
          quantityDelta: -qty,
          stockAfter: nextInv,
          notes: 'Real-time POS sync event',
        });
      }
      processed++;
    }

    res.json({ processed, totalEvents: events.length });
  } catch (err) {
    console.error('External sync error:', err);
    res.status(500).json({ error: 'External sales sync failed.' });
  }
});

// ==========================================
// 12. EXPENSES, PROFITABILITY, DASHBOARD & REPORTS
// ==========================================

apiRouter.get('/expenses', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const rows = await db
      .select()
      .from(expenses)
      .where(eq(expenses.businessId, biz.id))
      .orderBy(desc(expenses.expenseDate));
    res.json({ expenses: rows });
  } catch (err) {
    console.error('Get expenses error:', err);
    res.status(500).json({ error: 'Failed to load expenses.' });
  }
});

apiRouter.post('/expenses', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, category, description = '', amount, expenseDate, isRecurring = false } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;
    const amt = Number(amount);
    if (!category || !Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ error: 'Valid category and positive expense amount are required.' });
    }
    const [created] = await db
      .insert(expenses)
      .values({
        businessId: biz.id,
        category: String(category),
        description: String(description),
        amount: amt,
        expenseDate: expenseDate ? new Date(expenseDate) : new Date(),
        isRecurring: Boolean(isRecurring),
      })
      .returning();
    res.status(201).json({ expense: created });
  } catch (err) {
    console.error('Create expense error:', err);
    res.status(500).json({ error: 'Failed to save expense.' });
  }
});

apiRouter.delete('/expenses/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const expId = parsePositiveInt(req.params.id);
    if (!expId) return res.status(400).json({ error: 'Valid expense ID required.' });
    const [exp] = await db.select().from(expenses).where(eq(expenses.id, expId)).limit(1);
    if (!exp) return res.status(404).json({ error: 'Expense not found.' });
    const biz = await getOwnedBusiness(exp.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });
    await db.delete(expenses).where(eq(expenses.id, exp.id));
    res.json({ deleted: true });
  } catch (err) {
    console.error('Delete expense error:', err);
    res.status(500).json({ error: 'Failed to delete expense.' });
  }
});

apiRouter.get('/analytics/profitability', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const data = await computeProfitabilityAnalytics(biz.id);
    res.json(data);
  } catch (err) {
    console.error('Profitability error:', err);
    res.status(500).json({ error: 'Failed to compute profitability analytics.' });
  }
});

apiRouter.get('/dashboard', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;

    const [prof, inv, salesRows, prodRows, forecastRows, recRows, dsRows] = await Promise.all([
      computeProfitabilityAnalytics(biz.id),
      computeInventoryAnalytics(biz.id),
      db.select().from(sales).where(eq(sales.businessId, biz.id)),
      db.select().from(products).where(eq(products.businessId, biz.id)),
      db
        .select()
        .from(forecasts)
        .where(eq(forecasts.businessId, biz.id))
        .orderBy(desc(forecasts.generatedAt))
        .limit(5),
      db
        .select()
        .from(pricingRecommendations)
        .where(eq(pricingRecommendations.businessId, biz.id))
        .orderBy(desc(pricingRecommendations.createdAt))
        .limit(10),
      db
        .select()
        .from(datasets)
        .where(eq(datasets.businessId, biz.id))
        .orderBy(desc(datasets.createdAt)),
    ]);

    const prodMap = new Map(prodRows.map((p) => [p.id, p]));

    // Daily revenue & profit trend strictly from actual DB sales
    const byDate = new Map<string, { date: string; revenue: number; units: number; profit: number | null }>();
    for (const s of salesRows) {
      if (s.isReturn || s.quantity <= 0) continue;
      const d = s.transactionDate.toISOString().slice(0, 10);
      const cur = byDate.get(d) || { date: d, revenue: 0, units: 0, profit: prof.summary.hasCostData ? 0 : null };
      cur.revenue += s.totalRevenue;
      cur.units += s.quantity;
      const p = prodMap.get(s.productId);
      if (cur.profit !== null && p && p.procurementCost !== null) {
        const unitCost =
          p.procurementCost +
          p.deliveryCost +
          p.marketingCost +
          p.warehousingCost +
          p.otherExpenses +
          (p.platformCommissionPct / 100) * s.unitPrice;
        cur.profit += (s.unitPrice - unitCost) * s.quantity;
      }
      byDate.set(d, cur);
    }

    const trends = Array.from(byDate.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => ({
        date: t.date,
        revenue: Number(t.revenue.toFixed(2)),
        units: t.units,
        profit: t.profit !== null ? Number(t.profit.toFixed(2)) : null,
      }));

    // Channel distribution
    const byChannel = new Map<string, number>();
    for (const s of salesRows) {
      if (s.isReturn || s.quantity <= 0) continue;
      byChannel.set(s.channel, (byChannel.get(s.channel) || 0) + s.totalRevenue);
    }
    const salesDistribution = Array.from(byChannel.entries()).map(([channel, revenue]) => ({
      channel,
      revenue: Number(revenue.toFixed(2)),
    }));

    // Declining demand products (last 14d vs prior 14d when sufficient span exists)
    const sortedDates = trends.map((t) => t.date);
    const decliningProducts: Array<{ productId: number; name: string; sku: string; changePct: number }> = [];
    if (sortedDates.length >= 14) {
      const latestMs = new Date(`${sortedDates[sortedDates.length - 1]}T00:00:00Z`).getTime();
      const cut1 = latestMs - 14 * 86400000;
      const cut2 = latestMs - 28 * 86400000;

      for (const p of prodRows) {
        let recentQty = 0;
        let priorQty = 0;
        for (const s of salesRows) {
          if (s.productId !== p.id || s.isReturn || s.quantity <= 0) continue;
          const ms = s.transactionDate.getTime();
          if (ms >= cut1) recentQty += s.quantity;
          else if (ms >= cut2) priorQty += s.quantity;
        }
        if (priorQty > 0) {
          const changePct = ((recentQty - priorQty) / priorQty) * 100;
          if (changePct <= -15) {
            decliningProducts.push({
              productId: p.id,
              name: p.name,
              sku: p.sku,
              changePct: Number(changePct.toFixed(1)),
            });
          }
        }
      }
    }

    const latestForecast = forecastRows[0] || null;
    const profitableProducts = prof.productBreakdowns.filter(
      (p) => p.contributionProfit !== null && p.contributionProfit > 0,
    );
    const lowMarginProducts = prof.productBreakdowns.filter(
      (p) => p.marginPct !== null && p.marginPct < biz.targetProfitMargin && p.unitsSold > 0,
    );

    res.json({
      kpis: {
        totalRevenue: prof.summary.netRevenue,
        totalExpenses: prof.summary.totalExpenses,
        netProfit: prof.summary.netProfit,
        totalProducts: prodRows.length,
        totalTransactions: salesRows.length,
        currentInventory: inv.summary.productsWithInventory > 0 ? inv.summary.totalTrackedUnits : null,
        forecastedDemand: latestForecast ? latestForecast.totalPredictedDemand : null,
        expectedRevenue: latestForecast ? latestForecast.expectedRevenue : null,
        hasCostData: prof.summary.hasCostData,
      },
      trends,
      salesDistribution,
      profitableProducts: profitableProducts.slice(0, 5),
      lowMarginProducts: lowMarginProducts.slice(0, 5),
      decliningProducts: decliningProducts.slice(0, 5),
      lowStockAlerts: inv.items.filter((i) => i.status === 'low_stock'),
      recentRecommendations: recRows.map((r) => ({
        ...r,
        productName: prodMap.get(r.productId)?.name || 'Product',
      })),
      latestForecast,
      datasets: dsRows.map((d) => ({
        id: d.id,
        name: d.name,
        sourceType: d.sourceType,
        attribution: d.attribution,
        rowCount: d.validRowCount,
      })),
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    res.status(500).json({ error: 'Failed to load dashboard metrics.' });
  }
});

apiRouter.get('/reports', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const type = String(req.query.type || 'profitability');

    const generatedAt = new Date().toISOString();
    const dsRows = await db.select().from(datasets).where(eq(datasets.businessId, biz.id));
    const dataSources = dsRows.map((d) => `${d.name} (${d.sourceType}, ${d.validRowCount} valid rows)`);

    if (type === 'profitability') {
      const prof = await computeProfitabilityAnalytics(biz.id);
      return res.json({
        reportType: 'Product Profitability Report',
        generatedAt,
        businessName: biz.name,
        currency: biz.currency,
        dataSources,
        summary: prof.summary,
        rows: prof.productBreakdowns,
      });
    }

    if (type === 'inventory') {
      const inv = await computeInventoryAnalytics(biz.id);
      return res.json({
        reportType: 'Inventory & Reorder Report',
        generatedAt,
        businessName: biz.name,
        currency: biz.currency,
        dataSources,
        summary: inv.summary,
        rows: inv.items,
      });
    }

    if (type === 'pricing') {
      const recs = await db
        .select()
        .from(pricingRecommendations)
        .where(eq(pricingRecommendations.businessId, biz.id))
        .orderBy(desc(pricingRecommendations.createdAt));
      return res.json({
        reportType: 'Pricing Optimization Report',
        generatedAt,
        businessName: biz.name,
        currency: biz.currency,
        dataSources,
        rows: recs,
      });
    }

    if (type === 'forecasting') {
      const fRows = await db
        .select()
        .from(forecasts)
        .where(eq(forecasts.businessId, biz.id))
        .orderBy(desc(forecasts.generatedAt));
      return res.json({
        reportType: 'Demand Forecasting Report',
        generatedAt,
        businessName: biz.name,
        currency: biz.currency,
        dataSources,
        rows: fRows,
      });
    }

    if (type === 'customers') {
      const cRows = await db.select().from(customers).where(eq(customers.businessId, biz.id));
      return res.json({
        reportType: 'Customer Segmentation Report',
        generatedAt,
        businessName: biz.name,
        currency: biz.currency,
        dataSources,
        rows: cRows,
      });
    }

    // Sales daily / weekly / monthly aggregation
    const salesRows = await db
      .select()
      .from(sales)
      .where(eq(sales.businessId, biz.id))
      .orderBy(desc(sales.transactionDate));
    const bucket = new Map<string, { period: string; transactions: number; units: number; revenue: number }>();
    for (const s of salesRows) {
      const iso = s.transactionDate.toISOString();
      const key =
        type === 'monthly'
          ? iso.slice(0, 7)
          : type === 'weekly'
            ? `${iso.slice(0, 8)}W${Math.ceil(s.transactionDate.getUTCDate() / 7)}`
            : iso.slice(0, 10);
      const cur = bucket.get(key) || { period: key, transactions: 0, units: 0, revenue: 0 };
      cur.transactions++;
      cur.units += s.quantity;
      cur.revenue += s.totalRevenue;
      bucket.set(key, cur);
    }

    res.json({
      reportType: `${type.charAt(0).toUpperCase() + type.slice(1)} Performance Report`,
      generatedAt,
      businessName: biz.name,
      currency: biz.currency,
      dataSources,
      rows: Array.from(bucket.values()).map((r) => ({
        ...r,
        revenue: Number(r.revenue.toFixed(2)),
      })),
    });
  } catch (err) {
    console.error('Reports error:', err);
    res.status(500).json({ error: 'Failed to generate report.' });
  }
});

// ==========================================
// 12B. SMART BUSINESS REPORTS (PDF + SMTP EMAIL)
// ==========================================

function formatSmartReportMeta(row: typeof businessReports.$inferSelect) {
  return {
    id: row.id,
    businessId: row.businessId,
    reportType: row.reportType,
    periodType: row.periodType,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    title: row.title,
    recipientEmail: row.recipientEmail,
    reportSnapshot: row.reportSnapshot,
    pdfSha256: row.pdfSha256,
    pageCount: row.pageCount,
    emailStatus: row.emailStatus,
    emailSentAt: row.emailSentAt,
    emailMessageId: row.emailMessageId,
    emailError: row.emailError,
    createdAt: row.createdAt,
  };
}

function buildSafeReportFilename(title: string, reportId: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `marginlens_${slug || 'business_report'}_${reportId}.pdf`;
}

apiRouter.post('/reports/smart/generate', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, reportType = 'executive_summary', periodType = '30d', startDate, endDate } =
      req.body || {};

    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const validTypes: SmartReportType[] = ['executive_summary', 'detailed_business', 'ai_insights'];
    if (!validTypes.includes(reportType as SmartReportType)) {
      return res.status(400).json({
        error: 'Invalid reportType. Must be executive_summary, detailed_business, or ai_insights.',
      });
    }

    let period;
    try {
      period = resolveReportPeriod({ periodType: String(periodType), startDate, endDate });
    } catch (periodErr: any) {
      return res.status(400).json({ error: periodErr?.message || 'Invalid reporting period.' });
    }

    const dbUser = await getUserByUid(req.user!.uid);
    const recipientEmail = dbUser?.email || req.user!.email;

    const snapshot = await buildSmartReportSnapshot({
      business: biz,
      reportType: reportType as SmartReportType,
      period,
    });

    const { pdfBuffer, pdfSha256, pageCount } = renderBusinessReportPdf(snapshot);

    const [created] = await db
      .insert(businessReports)
      .values({
        businessId: biz.id,
        userUid: req.user!.uid,
        reportType: snapshot.reportType,
        periodType: period.periodType,
        periodStart: period.start,
        periodEnd: period.end,
        title: `${snapshot.reportTitle} (${period.label})`,
        recipientEmail,
        reportSnapshot: snapshot as unknown as Record<string, unknown>,
        pdfBase64: pdfBuffer.toString('base64'),
        pdfSha256,
        pageCount,
        emailStatus: 'not_sent',
      })
      .returning();

    res.status(201).json({
      report: formatSmartReportMeta(created),
    });
  } catch (err: any) {
    console.error('Generate smart report error:', err);
    res.status(500).json({ error: 'Failed to generate Smart Business Report.' });
  }
});

apiRouter.get('/reports/smart/history', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;

    const rows = await db
      .select({
        id: businessReports.id,
        businessId: businessReports.businessId,
        reportType: businessReports.reportType,
        periodType: businessReports.periodType,
        periodStart: businessReports.periodStart,
        periodEnd: businessReports.periodEnd,
        title: businessReports.title,
        recipientEmail: businessReports.recipientEmail,
        reportSnapshot: businessReports.reportSnapshot,
        pdfSha256: businessReports.pdfSha256,
        pageCount: businessReports.pageCount,
        emailStatus: businessReports.emailStatus,
        emailSentAt: businessReports.emailSentAt,
        emailMessageId: businessReports.emailMessageId,
        emailError: businessReports.emailError,
        createdAt: businessReports.createdAt,
      })
      .from(businessReports)
      .where(and(eq(businessReports.businessId, biz.id), eq(businessReports.userUid, req.user!.uid)))
      .orderBy(desc(businessReports.createdAt))
      .limit(30);

    res.json({
      reports: rows,
    });
  } catch (err) {
    console.error('Smart report history error:', err);
    res.status(500).json({ error: 'Failed to load business report history.' });
  }
});

apiRouter.get('/reports/smart/:id/pdf', requireAuth, async (req: AuthRequest, res) => {
  try {
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      return res.status(400).json({ error: 'Valid numeric report ID is required.' });
    }

    const [report] = await db
      .select()
      .from(businessReports)
      .where(eq(businessReports.id, reportId))
      .limit(1);

    if (!report) {
      return res.status(404).json({ error: 'Business report not found.' });
    }

    const biz = await getOwnedBusiness(report.businessId, req.user!.uid);
    if (!biz || report.userUid !== req.user!.uid) {
      return res.status(403).json({ error: 'Forbidden: You do not have access to this report.' });
    }

    const pdfBuffer = Buffer.from(report.pdfBase64, 'base64');
    const filename = buildSafeReportFilename(report.title, report.id);
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(pdfBuffer);
  } catch (err) {
    console.error('Smart report PDF download error:', err);
    res.status(500).json({ error: 'Failed to retrieve report PDF.' });
  }
});

// ==========================================
// 13. NOTIFICATIONS & GEMINI EXPLAINER
// ==========================================

apiRouter.get('/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.query.businessId);
    if (!biz) return;
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.businessId, biz.id))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    res.json({
      notifications: rows,
      emailProviderConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER),
    });
  } catch (err) {
    console.error('Get notifications error:', err);
    res.status(500).json({ error: 'Failed to load alerts.' });
  }
});

apiRouter.post('/notifications/scan', requireAuth, async (req: AuthRequest, res) => {
  try {
    const biz = await resolveBusinessForUser(req, res, req.body?.businessId);
    if (!biz) return;
    const generatedCount = await generateBusinessAlerts(biz.id, biz.targetProfitMargin);
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.businessId, biz.id))
      .orderBy(desc(notifications.createdAt));
    res.json({ generatedCount, notifications: rows });
  } catch (err) {
    console.error('Scan notifications error:', err);
    res.status(500).json({ error: 'Failed to scan business alerts.' });
  }
});

apiRouter.patch('/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  try {
    const notifId = parsePositiveInt(req.params.id);
    if (!notifId) return res.status(400).json({ error: 'Valid notification ID required.' });
    const [notif] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, notifId))
      .limit(1);
    if (!notif) return res.status(404).json({ error: 'Alert not found.' });
    const biz = await getOwnedBusiness(notif.businessId, req.user!.uid);
    if (!biz) return res.status(403).json({ error: 'Forbidden.' });

    const [updated] = await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.id, notif.id))
      .returning();
    res.json({ notification: updated });
  } catch (err) {
    console.error('Mark notification read error:', err);
    res.status(500).json({ error: 'Failed to update alert.' });
  }
});

apiRouter.post('/ai/explain', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { businessId, topic = 'business_qa', verifiedMetrics = {}, userQuestion } = req.body || {};
    const biz = await resolveBusinessForUser(req, res, businessId);
    if (!biz) return;

    const result = await generateVerifiedBusinessExplanation({
      topic,
      currency: biz.currency,
      businessName: biz.name,
      verifiedMetrics,
      userQuestion,
    });

    if (!result.usedGemini) {
      return res.status(503).json({
        error: result.error || 'Gemini explanation service unavailable.',
      });
    }
    res.json({ explanation: result.explanation });
  } catch (err: any) {
    console.error('Gemini explain error:', err);
    res.status(500).json({ error: err?.message || 'Failed to generate explanation.' });
  }
});
