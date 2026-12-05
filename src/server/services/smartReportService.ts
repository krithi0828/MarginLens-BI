import crypto from 'crypto';
import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { db } from '../../db/index.ts';
import {
  businesses,
  competitorPrices,
  competitors,
  customers,
  datasets,
  expenses,
  forecasts,
  modelEvaluations,
  modelVersions,
  notifications,
  pricingRecommendations,
  products,
  sales,
} from '../../db/schema.ts';
import { generateVerifiedBusinessExplanation } from '../ai/geminiExplainer.ts';
import { computeInventoryAnalytics } from './analyticsService.ts';

export type SmartReportType = 'executive_summary' | 'detailed_business' | 'ai_insights';
export type SmartPeriodType = '7d' | '30d' | '90d' | 'custom';

export interface ResolvedReportPeriod {
  periodType: SmartPeriodType;
  label: string;
  start: Date;
  end: Date;
  startDateStr: string;
  endDateStr: string;
}

export interface SmartReportSnapshot {
  reportType: SmartReportType;
  reportTitle: string;
  generatedAt: string;
  period: {
    periodType: SmartPeriodType;
    label: string;
    startDate: string;
    endDate: string;
  };
  business: {
    id: number;
    name: string;
    category: string;
    location: string;
    currency: string;
    pricingStrategy: string;
    targetProfitMarginPct: number;
    totalCatalogProducts: number;
    datasetsCount: number;
    dataSources: string[];
  };
  financials: {
    isHistoricalPeriodAvailable: boolean;
    transactionCount: number;
    unitsSold: number | null;
    returnedUnits: number | null;
    grossRevenue: number | null;
    returnsAmount: number | null;
    totalRevenue: number | null;
    totalExpenses: number | null;
    overheadExpenses: number | null;
    procurementCosts: number | null;
    productOpsCosts: number | null;
    grossProfit: number | null;
    netProfit: number | null;
    netMarginPct: number | null;
    hasCostData: boolean;
    periodDataNote: string | null;
  };
  bestPerformingProducts: Array<{
    productId: number;
    sku: string;
    name: string;
    category: string;
    unitsSold: number;
    netRevenue: number;
    contributionProfit: number | null;
    marginPct: number | null;
  }>;
  salesTrends: Array<{
    date: string;
    revenue: number;
    units: number;
    profit: number | null;
  }>;
  demandForecasts: {
    available: boolean;
    activeModelName: string | null;
    computeEngineLabel: string | null;
    evaluation: {
      mae: number;
      rmse: number;
      wape: number;
      r2: number | null;
      validationMethod: string;
      testCount: number;
    } | null;
    items: Array<{
      productName: string;
      horizonDays: number;
      horizonType: string;
      totalPredictedDemand: number;
      expectedRevenue: number;
      confidenceLevel: string;
      modelLabel: string;
      generatedAt: string;
    }>;
  };
  pricingRecommendations: {
    available: boolean;
    items: Array<{
      productName: string;
      currentPrice: number;
      recommendedPrice: number | null;
      expectedMarginPct: number | null;
      expectedContributionProfit: number | null;
      priceElasticity: number | null;
      pricingMethod: string;
      approvalStatus: string;
    }>;
  };
  inventoryAlerts: {
    available: boolean;
    productsWithInventory: number;
    totalTrackedUnits: number | null;
    lowStockCount: number | null;
    overstockCount: number | null;
    items: Array<{
      sku: string;
      name: string;
      currentInventory: number;
      minStockLevel: number;
      daysRemaining: number | null;
      recommendedReorderQty: number | null;
      status: string;
    }>;
    unreadAlerts: Array<{
      severity: string;
      title: string;
      message: string;
    }>;
  };
  customerSegmentation: {
    available: boolean;
    totalCustomers: number;
    segments: Array<{
      segment: string;
      customerCount: number;
      avgRecencyDays: number | null;
      avgFrequency: number | null;
      totalMonetary: number | null;
    }>;
  };
  competitorPricing: {
    available: boolean;
    items: Array<{
      productName: string;
      competitorName: string;
      yourPrice: number;
      competitorPrice: number;
      priceDiffPct: number;
      observedAt: string;
    }>;
  };
  risks: string[];
  opportunities: string[];
  recommendations: string[];
  aiInsights: {
    requested: boolean;
    usedGemini: boolean;
    narrative: string;
    note: string | null;
  };
}

export function resolveReportPeriod(params: {
  periodType: string;
  startDate?: string;
  endDate?: string;
  now?: Date;
}): ResolvedReportPeriod {
  const periodType = params.periodType as SmartPeriodType;
  if (!['7d', '30d', '90d', 'custom'].includes(periodType)) {
    throw new Error('Invalid periodType. Must be 7d, 30d, 90d, or custom.');
  }

  const now = params.now ? new Date(params.now.getTime()) : new Date();

  if (periodType === 'custom') {
    if (!params.startDate || !params.endDate) {
      throw new Error('Custom reporting period requires both startDate and endDate.');
    }
    const startRaw = String(params.startDate).trim();
    const endRaw = String(params.endDate).trim();
    const start = new Date(startRaw.length === 10 ? `${startRaw}T00:00:00.000Z` : startRaw);
    const end = new Date(endRaw.length === 10 ? `${endRaw}T23:59:59.999Z` : endRaw);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new Error('Invalid custom startDate or endDate format.');
    }
    if (start.getTime() > end.getTime()) {
      throw new Error('Custom startDate must be on or before endDate.');
    }
    const diffDays = (end.getTime() - start.getTime()) / 86400000;
    if (diffDays > 3660) {
      throw new Error('Custom date range cannot exceed 10 years.');
    }

    return {
      periodType: 'custom',
      label: `Custom (${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)})`,
      start,
      end,
      startDateStr: start.toISOString().slice(0, 10),
      endDateStr: end.toISOString().slice(0, 10),
    };
  }

  const days = periodType === '7d' ? 7 : periodType === '30d' ? 30 : 90;
  const end = now;
  const start = new Date(end.getTime() - days * 86400000);
  start.setUTCHours(0, 0, 0, 0);

  return {
    periodType,
    label: `Last ${days} days`,
    start,
    end,
    startDateStr: start.toISOString().slice(0, 10),
    endDateStr: end.toISOString().slice(0, 10),
  };
}

function getReportTitle(reportType: SmartReportType): string {
  if (reportType === 'executive_summary') return 'Executive Summary Business Report';
  if (reportType === 'detailed_business') return 'Detailed Business Intelligence Report';
  return 'AI Insights & Strategic Action Report';
}

function formatPdfCurrency(value: number | null | undefined, currency: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Data unavailable';
  }
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
  return `${currency} ${formatted}`;
}

function formatPdfNumber(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Data unavailable';
  }
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

function formatPdfPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Data unavailable';
  }
  return `${value.toFixed(1)}%`;
}

export async function buildSmartReportSnapshot(params: {
  business: typeof businesses.$inferSelect;
  reportType: SmartReportType;
  period: ResolvedReportPeriod;
}): Promise<SmartReportSnapshot> {
  const { business, reportType, period } = params;
  const generatedAt = new Date().toISOString();

  const [
    prodRows,
    periodSales,
    allSalesSample,
    periodExpenses,
    dsRows,
    forecastRows,
    modelRows,
    recRows,
    invAnalytics,
    customerRows,
    compRows,
    compPriceRows,
    alertRows,
  ] = await Promise.all([
    db.select().from(products).where(eq(products.businessId, business.id)),
    db
      .select()
      .from(sales)
      .where(
        and(
          eq(sales.businessId, business.id),
          gte(sales.transactionDate, period.start),
          lte(sales.transactionDate, period.end),
        ),
      ),
    db
      .select({ transactionDate: sales.transactionDate })
      .from(sales)
      .where(eq(sales.businessId, business.id))
      .orderBy(desc(sales.transactionDate))
      .limit(1),
    db
      .select()
      .from(expenses)
      .where(
        and(
          eq(expenses.businessId, business.id),
          gte(expenses.expenseDate, period.start),
          lte(expenses.expenseDate, period.end),
        ),
      ),
    db
      .select()
      .from(datasets)
      .where(eq(datasets.businessId, business.id))
      .orderBy(desc(datasets.createdAt)),
    db
      .select()
      .from(forecasts)
      .where(eq(forecasts.businessId, business.id))
      .orderBy(desc(forecasts.generatedAt))
      .limit(12),
    db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.businessId, business.id))
      .orderBy(desc(modelVersions.isActive), desc(modelVersions.trainedAt))
      .limit(5),
    db
      .select()
      .from(pricingRecommendations)
      .where(eq(pricingRecommendations.businessId, business.id))
      .orderBy(desc(pricingRecommendations.createdAt))
      .limit(12),
    computeInventoryAnalytics(business.id),
    db.select().from(customers).where(eq(customers.businessId, business.id)),
    db.select().from(competitors).where(eq(competitors.businessId, business.id)),
    db
      .select()
      .from(competitorPrices)
      .where(eq(competitorPrices.businessId, business.id))
      .orderBy(desc(competitorPrices.observedAt))
      .limit(20),
    db
      .select()
      .from(notifications)
      .where(eq(notifications.businessId, business.id))
      .orderBy(desc(notifications.createdAt))
      .limit(10),
  ]);

  const prodMap = new Map(prodRows.map((p) => [p.id, p]));
  const compMap = new Map(compRows.map((c) => [c.id, c]));

  // Aggregate period sales strictly within [period.start, period.end]
  const prodAgg = new Map<
    number,
    {
      unitsSold: number;
      returnedUnits: number;
      grossRevenue: number;
      returnsAmount: number;
    }
  >();
  const trendMap = new Map<string, { date: string; revenue: number; units: number; profit: number | null }>();

  let totalGrossRevenue = 0;
  let totalReturns = 0;
  let totalUnitsSold = 0;
  let totalReturnedUnits = 0;

  for (const s of periodSales) {
    const p = prodMap.get(s.productId);
    const cur = prodAgg.get(s.productId) || {
      unitsSold: 0,
      returnedUnits: 0,
      grossRevenue: 0,
      returnsAmount: 0,
    };

    if (s.isReturn || s.quantity < 0) {
      const absQty = Math.abs(s.quantity);
      const absRev = Math.abs(s.totalRevenue);
      cur.returnedUnits += absQty;
      cur.returnsAmount += absRev;
      totalReturnedUnits += absQty;
      totalReturns += absRev;
    } else {
      cur.unitsSold += s.quantity;
      cur.grossRevenue += s.totalRevenue;
      totalUnitsSold += s.quantity;
      totalGrossRevenue += s.totalRevenue;

      const dayKey = s.transactionDate.toISOString().slice(0, 10);
      const dayEntry = trendMap.get(dayKey) || { date: dayKey, revenue: 0, units: 0, profit: 0 };
      dayEntry.revenue += s.totalRevenue;
      dayEntry.units += s.quantity;
      if (p && p.procurementCost !== null && p.procurementCost !== undefined && dayEntry.profit !== null) {
        const unitCost =
          p.procurementCost +
          p.deliveryCost +
          p.marketingCost +
          p.warehousingCost +
          p.otherExpenses +
          (p.platformCommissionPct / 100) * s.unitPrice;
        dayEntry.profit += (s.unitPrice - unitCost) * s.quantity;
      } else {
        dayEntry.profit = null;
      }
      trendMap.set(dayKey, dayEntry);
    }

    prodAgg.set(s.productId, cur);
  }

  let totalProcurement = 0;
  let totalProductOpsCosts = 0;
  let productsWithCostInPeriod = 0;
  let productsSoldInPeriodCount = 0;

  const bestProductsRaw: SmartReportSnapshot['bestPerformingProducts'] = [];
  for (const [productId, stat] of prodAgg.entries()) {
    const p = prodMap.get(productId);
    if (!p) continue;
    productsSoldInPeriodCount++;
    const netUnits = Math.max(0, stat.unitsSold - stat.returnedUnits);
    const netRev = Math.max(0, stat.grossRevenue - stat.returnsAmount);
    const hasCost = p.procurementCost !== null && p.procurementCost !== undefined;

    const deliv = p.deliveryCost * netUnits;
    const mkt = p.marketingCost * netUnits;
    const wh = p.warehousingCost * netUnits;
    const comm = (p.platformCommissionPct / 100) * netRev;
    const other = p.otherExpenses * netUnits;
    const ops = deliv + mkt + wh + comm + other;
    totalProductOpsCosts += ops;

    let contribProfit: number | null = null;
    let marginPct: number | null = null;
    if (hasCost) {
      productsWithCostInPeriod++;
      const proc = (p.procurementCost ?? 0) * netUnits;
      totalProcurement += proc;
      contribProfit = Number((netRev - proc - ops).toFixed(2));
      marginPct = netRev > 0 ? Number(((contribProfit / netRev) * 100).toFixed(2)) : null;
    }

    bestProductsRaw.push({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category,
      unitsSold: stat.unitsSold,
      netRevenue: Number(netRev.toFixed(2)),
      contributionProfit: contribProfit,
      marginPct,
    });
  }

  bestProductsRaw.sort((a, b) => b.netRevenue - a.netRevenue);

  const overheadExpenses = periodExpenses.reduce((acc, e) => acc + e.amount, 0);
  const hasSalesInPeriod = periodSales.length > 0;
  const hasAnyExpensesInPeriod =
    periodExpenses.length > 0 || productsWithCostInPeriod > 0 || totalProductOpsCosts > 0;
  const hasCostData = productsWithCostInPeriod > 0;

  const netRevenue = hasSalesInPeriod
    ? Number(Math.max(0, totalGrossRevenue - totalReturns).toFixed(2))
    : null;
  const totalExpenses = hasAnyExpensesInPeriod
    ? Number((totalProcurement + totalProductOpsCosts + overheadExpenses).toFixed(2))
    : null;
  const grossProfit =
    hasSalesInPeriod && hasCostData && netRevenue !== null
      ? Number((netRevenue - totalProcurement).toFixed(2))
      : null;
  const netProfit =
    hasSalesInPeriod && hasCostData && netRevenue !== null && totalExpenses !== null
      ? Number((netRevenue - totalExpenses).toFixed(2))
      : null;
  const netMarginPct =
    netProfit !== null && netRevenue !== null && netRevenue > 0
      ? Number(((netProfit / netRevenue) * 100).toFixed(2))
      : null;

  let periodDataNote: string | null = null;
  if (!hasSalesInPeriod) {
    if (allSalesSample.length > 0) {
      const latestHistorical = allSalesSample[0].transactionDate.toISOString().slice(0, 10);
      periodDataNote = `No sales transactions were recorded between ${period.startDateStr} and ${period.endDateStr}. Most recent recorded transaction is dated ${latestHistorical}; use Custom Date Range to report on historical intervals.`;
    } else {
      periodDataNote = 'No sales transactions are available in the database yet.';
    }
  } else if (!hasCostData) {
    periodDataNote =
      'Procurement cost data is unavailable for products sold in this period; gross and net profit are marked Data unavailable.';
  } else if (productsWithCostInPeriod < productsSoldInPeriodCount) {
    periodDataNote = `${productsSoldInPeriodCount - productsWithCostInPeriod} product(s) sold in this period lack procurement costs; profit figures reflect costed SKUs only.`;
  }

  const salesTrends = Array.from(trendMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((t) => ({
      date: t.date,
      revenue: Number(t.revenue.toFixed(2)),
      units: t.units,
      profit: hasCostData && t.profit !== null ? Number(t.profit.toFixed(2)) : null,
    }));

  // Forecasts & active model evaluation
  const activeModel = modelRows.find((m) => m.isActive) || modelRows[0] || null;
  let latestEval: SmartReportSnapshot['demandForecasts']['evaluation'] = null;
  if (activeModel) {
    const evalRows = await db
      .select()
      .from(modelEvaluations)
      .where(eq(modelEvaluations.modelVersionId, activeModel.id))
      .orderBy(desc(modelEvaluations.evaluatedAt))
      .limit(1);
    if (evalRows[0]) {
      latestEval = {
        mae: Number(evalRows[0].mae.toFixed(2)),
        rmse: Number(evalRows[0].rmse.toFixed(2)),
        wape: Number(evalRows[0].wape.toFixed(2)),
        r2: evalRows[0].r2 !== null ? Number(evalRows[0].r2.toFixed(3)) : null,
        validationMethod: evalRows[0].validationMethod,
        testCount: evalRows[0].testCount,
      };
    }
  }

  const forecastItems = forecastRows.map((f) => {
    const prod = f.productId ? prodMap.get(f.productId) : null;
    const engineName =
      f.computeEngine === 'python_fastapi_ml' || f.computeEngine === 'python_xgboost'
        ? 'Python XGBoost'
        : f.computeEngine === 'built_in_ts_ml'
          ? 'TypeScript Gradient Boosting'
          : f.computeEngine;
    return {
      productName: prod ? prod.name : 'Business Aggregate',
      horizonDays: f.horizonDays,
      horizonType: f.horizonType,
      totalPredictedDemand: Number(f.totalPredictedDemand.toFixed(1)),
      expectedRevenue: Number(f.expectedRevenue.toFixed(2)),
      confidenceLevel: f.confidenceLevel,
      modelLabel: f.modelLabel || engineName,
      generatedAt: f.generatedAt.toISOString().slice(0, 10),
    };
  });

  // Pricing Recommendations
  const pricingItems = recRows.map((r) => ({
    productName: prodMap.get(r.productId)?.name || `Product #${r.productId}`,
    currentPrice: Number(r.currentPrice.toFixed(2)),
    recommendedPrice: r.recommendedPrice !== null ? Number(r.recommendedPrice.toFixed(2)) : null,
    expectedMarginPct: r.expectedMarginPct !== null ? Number(r.expectedMarginPct.toFixed(1)) : null,
    expectedContributionProfit:
      r.expectedContributionProfit !== null ? Number(r.expectedContributionProfit.toFixed(2)) : null,
    priceElasticity: r.priceElasticity !== null ? Number(r.priceElasticity.toFixed(2)) : null,
    pricingMethod: r.pricingMethod,
    approvalStatus: r.approvalStatus,
  }));

  // Inventory alerts
  const hasInventoryData = invAnalytics.summary.productsWithInventory > 0;
  const alertedInventory = invAnalytics.items
    .filter((i) => i.currentInventory !== null && (i.status === 'low_stock' || i.status === 'overstock'))
    .slice(0, 10)
    .map((i) => ({
      sku: i.sku,
      name: i.name,
      currentInventory: i.currentInventory!,
      minStockLevel: i.minStockLevel,
      daysRemaining: i.daysRemaining,
      recommendedReorderQty: i.recommendedReorderQty,
      status: i.status,
    }));

  // Customer segmentation
  const segMap = new Map<
    string,
    { count: number; recencySum: number; recencyCount: number; freqSum: number; freqCount: number; monetarySum: number; monetaryCount: number }
  >();
  for (const c of customerRows) {
    const seg = c.segment?.trim() || 'Unsegmented';
    const cur = segMap.get(seg) || {
      count: 0,
      recencySum: 0,
      recencyCount: 0,
      freqSum: 0,
      freqCount: 0,
      monetarySum: 0,
      monetaryCount: 0,
    };
    cur.count++;
    if (c.rfmRecencyDays !== null) {
      cur.recencySum += c.rfmRecencyDays;
      cur.recencyCount++;
    }
    if (c.rfmFrequency !== null) {
      cur.freqSum += c.rfmFrequency;
      cur.freqCount++;
    }
    if (c.rfmMonetary !== null) {
      cur.monetarySum += c.rfmMonetary;
      cur.monetaryCount++;
    }
    segMap.set(seg, cur);
  }
  const hasCustomerSegments =
    customerRows.length > 0 && Array.from(segMap.keys()).some((k) => k !== 'Unsegmented');

  const segmentList = Array.from(segMap.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .map(([segment, s]) => ({
      segment,
      customerCount: s.count,
      avgRecencyDays: s.recencyCount > 0 ? Number((s.recencySum / s.recencyCount).toFixed(1)) : null,
      avgFrequency: s.freqCount > 0 ? Number((s.freqSum / s.freqCount).toFixed(1)) : null,
      totalMonetary: s.monetaryCount > 0 ? Number(s.monetarySum.toFixed(2)) : null,
    }));

  // Competitor pricing
  const compItems = compPriceRows
    .map((cp) => {
      const prod = prodMap.get(cp.productId);
      const comp = compMap.get(cp.competitorId);
      if (!prod || prod.currentPrice <= 0) return null;
      const diffPct = Number(
        (((prod.currentPrice - cp.competitorPrice) / cp.competitorPrice) * 100).toFixed(1),
      );
      return {
        productName: prod.name,
        competitorName: comp?.name || cp.sourceLabel || 'Competitor',
        yourPrice: Number(prod.currentPrice.toFixed(2)),
        competitorPrice: Number(cp.competitorPrice.toFixed(2)),
        priceDiffPct: diffPct,
        observedAt: cp.observedAt.toISOString().slice(0, 10),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  // Derive verified Risks & Opportunities strictly from real DB records
  const risks: string[] = [];
  const opportunities: string[] = [];
  const recommendations: string[] = [];

  if (!hasSalesInPeriod) {
    risks.push(
      `No recorded sales transactions in the selected period (${period.startDateStr} to ${period.endDateStr}).`,
    );
  }
  if (!hasCostData && prodRows.length > 0) {
    risks.push(
      'Procurement cost data is missing across catalog SKUs, preventing accurate gross/net profit verification.',
    );
    recommendations.push(
      'Enter procurement and fulfillment unit costs for active SKUs in the Products module to unlock true contribution margin tracking.',
    );
  }

  const lowStockItems = alertedInventory.filter((i) => i.status === 'low_stock');
  if (lowStockItems.length > 0) {
    const names = lowStockItems.slice(0, 3).map((i) => `${i.name} (${i.currentInventory} left)`).join(', ');
    risks.push(`${lowStockItems.length} SKU(s) are in low-stock risk status: ${names}.`);
    recommendations.push(
      `Issue purchase reorders for ${lowStockItems.slice(0, 3).map((i) => i.sku).join(', ')} based on computed reorder quantities.`,
    );
  }

  const overstockItems = alertedInventory.filter((i) => i.status === 'overstock');
  if (overstockItems.length > 0) {
    risks.push(
      `${overstockItems.length} SKU(s) carry excess stock above 90 days of demand, tying up working capital.`,
    );
    opportunities.push(
      `Run margin-guarded bundle or targeted promotions on overstocked SKUs (${overstockItems.slice(0, 2).map((i) => i.name).join(', ')}).`,
    );
  }

  const lowMarginProducts = bestProductsRaw.filter(
    (p) => p.marginPct !== null && p.marginPct < business.targetProfitMargin,
  );
  if (lowMarginProducts.length > 0) {
    risks.push(
      `${lowMarginProducts.length} active SKU(s) earned below your ${business.targetProfitMargin}% target profit margin during this period.`,
    );
  }

  const undercutItems = compItems.filter((c) => c.priceDiffPct >= 8);
  if (undercutItems.length > 0) {
    risks.push(
      `Competitors undercut ${undercutItems.length} tracked SKU(s) by 8% or more (e.g., ${undercutItems[0].productName}: yours ${formatPdfCurrency(undercutItems[0].yourPrice, business.currency)} vs ${formatPdfCurrency(undercutItems[0].competitorPrice, business.currency)}).`,
    );
  }

  const pendingPricing = pricingItems.filter(
    (r) => r.approvalStatus === 'pending' && r.recommendedPrice !== null,
  );
  if (pendingPricing.length > 0) {
    opportunities.push(
      `${pendingPricing.length} pending dynamic pricing recommendation(s) await review (top candidate: ${pendingPricing[0].productName} at ${formatPdfCurrency(pendingPricing[0].recommendedPrice, business.currency)}).`,
    );
    recommendations.push(
      'Review and approve/test pending dynamic pricing recommendations in Pricing Optimization after verifying elasticity reliability.',
    );
  }

  const underpricedVsComp = compItems.filter((c) => c.priceDiffPct <= -8);
  if (underpricedVsComp.length > 0) {
    opportunities.push(
      `${underpricedVsComp.length} SKU(s) are priced 8%+ below tracked competitors, creating potential margin-expansion headroom.`,
    );
  }

  if (activeModel && (activeModel.driftStatus === 'warning' || activeModel.driftStatus === 'critical')) {
    risks.push(
      `Demand drift detected (${activeModel.driftStatus}) on active model ${activeModel.modelName}.`,
    );
    recommendations.push(
      'Retrain demand forecasting models in Model Monitoring with the latest transactions to restore accuracy.',
    );
  }

  if (forecastItems.length === 0) {
    recommendations.push(
      'Train and run Demand Forecasting to generate SKU-level demand projections and safer reorder targets.',
    );
  }
  if (!hasCustomerSegments && customerRows.length === 0) {
    recommendations.push(
      'Ingest customer identifiers in future sales datasets to activate RFM & clustering segmentation insights.',
    );
  }

  if (risks.length === 0) {
    risks.push('No immediate operational or margin risks detected within available data.');
  }
  if (opportunities.length === 0) {
    opportunities.push('Run pricing optimization and demand forecasts across core SKUs to identify new margin opportunities.');
  }
  if (recommendations.length === 0) {
    recommendations.push('Maintain current pricing guardrails and monitor inventory turnover weekly.');
  }

  const snapshot: SmartReportSnapshot = {
    reportType,
    reportTitle: getReportTitle(reportType),
    generatedAt,
    period: {
      periodType: period.periodType,
      label: period.label,
      startDate: period.startDateStr,
      endDate: period.endDateStr,
    },
    business: {
      id: business.id,
      name: business.name,
      category: business.category,
      location: business.location,
      currency: business.currency,
      pricingStrategy: business.pricingStrategy,
      targetProfitMarginPct: business.targetProfitMargin,
      totalCatalogProducts: prodRows.length,
      datasetsCount: dsRows.length,
      dataSources: dsRows.map((d) => `${d.name} (${d.validRowCount} rows)`),
    },
    financials: {
      isHistoricalPeriodAvailable: hasSalesInPeriod,
      transactionCount: periodSales.length,
      unitsSold: hasSalesInPeriod ? totalUnitsSold : null,
      returnedUnits: hasSalesInPeriod ? totalReturnedUnits : null,
      grossRevenue: hasSalesInPeriod ? Number(totalGrossRevenue.toFixed(2)) : null,
      returnsAmount: hasSalesInPeriod ? Number(totalReturns.toFixed(2)) : null,
      totalRevenue: netRevenue,
      totalExpenses,
      overheadExpenses: periodExpenses.length > 0 ? Number(overheadExpenses.toFixed(2)) : null,
      procurementCosts: hasCostData ? Number(totalProcurement.toFixed(2)) : null,
      productOpsCosts: hasSalesInPeriod ? Number(totalProductOpsCosts.toFixed(2)) : null,
      grossProfit,
      netProfit,
      netMarginPct,
      hasCostData,
      periodDataNote,
    },
    bestPerformingProducts: bestProductsRaw.slice(0, 8),
    salesTrends,
    demandForecasts: {
      available: forecastItems.length > 0,
      activeModelName: activeModel ? `${activeModel.modelName} (v${activeModel.versionNumber})` : null,
      computeEngineLabel: activeModel
        ? activeModel.computeEngine === 'python_xgboost'
          ? 'Python XGBoost'
          : 'TypeScript Gradient Boosting'
        : null,
      evaluation: latestEval,
      items: forecastItems.slice(0, 8),
    },
    pricingRecommendations: {
      available: pricingItems.length > 0,
      items: pricingItems.slice(0, 8),
    },
    inventoryAlerts: {
      available: hasInventoryData,
      productsWithInventory: invAnalytics.summary.productsWithInventory,
      totalTrackedUnits: hasInventoryData ? invAnalytics.summary.totalTrackedUnits : null,
      lowStockCount: hasInventoryData ? invAnalytics.summary.lowStockCount : null,
      overstockCount: hasInventoryData ? invAnalytics.summary.overstockCount : null,
      items: alertedInventory,
      unreadAlerts: alertRows.slice(0, 6).map((a) => ({
        severity: a.severity,
        title: a.title,
        message: a.message,
      })),
    },
    customerSegmentation: {
      available: customerRows.length > 0,
      totalCustomers: customerRows.length,
      segments: segmentList,
    },
    competitorPricing: {
      available: compItems.length > 0,
      items: compItems.slice(0, 8),
    },
    risks,
    opportunities,
    recommendations,
    aiInsights: {
      requested: reportType === 'ai_insights',
      usedGemini: false,
      narrative: '',
      note: null,
    },
  };

  if (reportType === 'ai_insights') {
    const aiRes = await generateVerifiedBusinessExplanation({
      topic: 'smart_business_report',
      currency: business.currency,
      businessName: business.name,
      verifiedMetrics: {
        period: snapshot.period,
        financials: snapshot.financials,
        topProducts: snapshot.bestPerformingProducts.slice(0, 5),
        demandForecasts: snapshot.demandForecasts,
        pricingRecommendations: snapshot.pricingRecommendations.items.slice(0, 5),
        inventorySummary: {
          available: snapshot.inventoryAlerts.available,
          lowStockCount: snapshot.inventoryAlerts.lowStockCount,
          overstockCount: snapshot.inventoryAlerts.overstockCount,
        },
        customerSegments: snapshot.customerSegmentation.segments.slice(0, 5),
        competitorPricingSample: snapshot.competitorPricing.items.slice(0, 5),
        risks: snapshot.risks,
        opportunities: snapshot.opportunities,
      },
    });

    if (aiRes.usedGemini && aiRes.explanation) {
      snapshot.aiInsights = {
        requested: true,
        usedGemini: true,
        narrative: aiRes.explanation,
        note: 'Generated from verified PostgreSQL metrics and ML model outputs.',
      };
    } else {
      snapshot.aiInsights = {
        requested: true,
        usedGemini: false,
        narrative:
          'AI narrative synthesis unavailable because Gemini API credentials are not active in this environment. All quantitative findings, risks, and recommendations below reflect verified PostgreSQL and ML outputs.',
        note: aiRes.error || 'Gemini API unavailable.',
      };
    }
  }

  return snapshot;
}

export function renderBusinessReportPdf(snapshot: SmartReportSnapshot): {
  pdfBuffer: Buffer;
  pdfSha256: string;
  pageCount: number;
} {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 18;
  const currency = snapshot.business.currency;

  let y = margin;

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > bottomLimit) {
      doc.addPage();
      y = margin + 4;
    }
  };

  const drawSectionHeader = (title: string, badge?: string) => {
    ensureSpace(14);
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(margin, y, contentWidth, 8, 1.5, 1.5, 'F');
    doc.setFillColor(29, 78, 216);
    doc.rect(margin, y, 2.2, 8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title, margin + 5, y + 5.4);

    if (badge) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(30, 64, 175);
      doc.text(badge, pageWidth - margin - 3, y + 5.3, { align: 'right' });
    }
    y += 11;
  };

  const drawBulletList = (items: string[], accentRgb: [number, number, number]) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    for (const item of items) {
      const wrapped = doc.splitTextToSize(item, contentWidth - 7);
      ensureSpace(wrapped.length * 4.4 + 2);
      doc.setFillColor(accentRgb[0], accentRgb[1], accentRgb[2]);
      doc.circle(margin + 2.2, y - 1.1, 0.9, 'F');
      doc.text(wrapped, margin + 5.5, y);
      y += wrapped.length * 4.3 + 1.8;
    }
    y += 2;
  };

  const drawUnavailableNote = (message: string) => {
    ensureSpace(10);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    const wrapped = doc.splitTextToSize(message, contentWidth);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 4.3 + 4;
  };

  const drawRevenueTrendChart = () => {
    const raw = snapshot.salesTrends;
    if (!raw.length) {
      drawUnavailableNote('Sales trend chart omitted: Data unavailable for the selected period.');
      return;
    }
    // Downsample to max 16 bars if period spans many days so bars & labels stay legible
    const step = Math.max(1, Math.ceil(raw.length / 16));
    const series = raw.filter((_, idx) => idx % step === 0).slice(0, 16);

    ensureSpace(58);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Revenue Trend (Historical Period)', margin, y);
    y += 3;

    const chartX = margin + 16;
    const chartY = y + 2;
    const chartW = contentWidth - 18;
    const chartH = 38;
    const maxVal = Math.max(...series.map((s) => s.revenue), 1);

    // Chart border & horizontal grid lines
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    for (let g = 0; g <= 3; g++) {
      const gy = chartY + (chartH * g) / 3;
      doc.line(chartX, gy, chartX + chartW, gy);
      const tickVal = maxVal * (1 - g / 3);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text(
        tickVal >= 1000 ? `${(tickVal / 1000).toFixed(1)}k` : tickVal.toFixed(0),
        chartX - 2,
        gy + 1.2,
        { align: 'right' },
      );
    }

    const slotW = chartW / series.length;
    const barW = Math.min(9, slotW * 0.62);

    series.forEach((pt, idx) => {
      const h = Math.max(0.8, (pt.revenue / maxVal) * chartH);
      const bx = chartX + idx * slotW + (slotW - barW) / 2;
      const by = chartY + chartH - h;
      doc.setFillColor(29, 78, 216);
      doc.rect(bx, by, barW, h, 'F');

      if (pt.profit !== null && pt.profit > 0) {
        const ph = Math.min(h, (pt.profit / maxVal) * chartH);
        doc.setFillColor(16, 185, 129);
        doc.rect(bx + barW * 0.25, chartY + chartH - ph, barW * 0.5, ph, 'F');
      }

      if (idx === 0 || idx === series.length - 1 || idx % Math.ceil(series.length / 4) === 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        doc.setTextColor(71, 85, 105);
        doc.text(pt.date.slice(5), bx + barW / 2, chartY + chartH + 4, { align: 'center' });
      }
    });

    // Legend
    doc.setFillColor(29, 78, 216);
    doc.rect(chartX, chartY + chartH + 7, 3, 2.2, 'F');
    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    doc.text('Revenue', chartX + 4.5, chartY + chartH + 9);
    if (snapshot.financials.hasCostData) {
      doc.setFillColor(16, 185, 129);
      doc.rect(chartX + 24, chartY + chartH + 7, 3, 2.2, 'F');
      doc.text('Contribution Profit', chartX + 28.5, chartY + chartH + 9);
    }

    y = chartY + chartH + 14;
  };

  const drawTopProductsChart = () => {
    const items = snapshot.bestPerformingProducts.slice(0, 6);
    if (!items.length) {
      drawUnavailableNote('Top products chart omitted: Data unavailable for the selected period.');
      return;
    }

    ensureSpace(14 + items.length * 8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Top Products by Net Revenue', margin, y);
    y += 5;

    const maxRev = Math.max(...items.map((p) => p.netRevenue), 1);
    const labelW = 54;
    const valW = 32;
    const barAreaW = contentWidth - labelW - valW - 4;

    for (const p of items) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(30, 41, 59);
      const shortName = p.name.length > 26 ? `${p.name.slice(0, 24)}..` : p.name;
      doc.text(shortName, margin, y + 3.5);

      doc.setFillColor(241, 245, 249);
      doc.roundedRect(margin + labelW, y, barAreaW, 4.4, 0.8, 0.8, 'F');

      const fillW = Math.max(1.5, (p.netRevenue / maxRev) * barAreaW);
      doc.setFillColor(15, 23, 42);
      doc.roundedRect(margin + labelW, y, fillW, 4.4, 0.8, 0.8, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(formatPdfCurrency(p.netRevenue, currency), pageWidth - margin, y + 3.5, {
        align: 'right',
      });
      y += 6.8;
    }
    y += 3;
  };

  // =====================================
  // PAGE 1 HEADER & BUSINESS OVERVIEW
  // =====================================
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 32, 'F');
  doc.setFillColor(29, 78, 216);
  doc.rect(0, 32, pageWidth, 1.5, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(255, 255, 255);
  doc.text('MarginLens BI', margin, 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(191, 219, 254);
  doc.text(snapshot.reportTitle, margin, 21);

  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(`Business: ${snapshot.business.name}`, pageWidth - margin, 12, { align: 'right' });
  doc.text(`Period: ${snapshot.period.label}`, pageWidth - margin, 18, { align: 'right' });
  doc.text(`Generated: ${snapshot.generatedAt.slice(0, 19).replace('T', ' ')} UTC`, pageWidth - margin, 24, {
    align: 'right',
  });

  y = 40;

  // Business Overview Card
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 21, 1.5, 1.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Business Profile & Data Provenance', margin + 4, y + 5.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Category: ${snapshot.business.category}  |  Location: ${snapshot.business.location}  |  Currency: ${currency}  |  Target Margin: ${snapshot.business.targetProfitMarginPct}%`,
    margin + 4,
    y + 11,
  );
  doc.text(
    `Reporting Window: ${snapshot.period.startDate} to ${snapshot.period.endDate}  |  Catalog SKUs: ${snapshot.business.totalCatalogProducts}  |  Datasets: ${snapshot.business.datasetsCount}`,
    margin + 4,
    y + 16.5,
  );
  y += 26;

  // KPI Grid (Historical Financials + ML Forecast)
  drawSectionHeader('Executive KPI Snapshot', 'VERIFIED POSTGRESQL & ML OUTPUTS');

  const kpiCards = [
    {
      label: 'Total Net Revenue (Period)',
      value: formatPdfCurrency(snapshot.financials.totalRevenue, currency),
      sub:
        snapshot.financials.transactionCount > 0
          ? `${formatPdfNumber(snapshot.financials.transactionCount)} transactions`
          : 'No period transactions',
    },
    {
      label: 'Total Tracked Expenses',
      value: formatPdfCurrency(snapshot.financials.totalExpenses, currency),
      sub:
        snapshot.financials.overheadExpenses !== null
          ? `Includes ${formatPdfCurrency(snapshot.financials.overheadExpenses, currency)} overhead`
          : 'Period overhead unavailable',
    },
    {
      label: 'Gross Profit (Period)',
      value: formatPdfCurrency(snapshot.financials.grossProfit, currency),
      sub: snapshot.financials.hasCostData ? 'Revenue minus COGS' : 'Procurement costs unavailable',
    },
    {
      label: 'Net Profit & Margin',
      value: formatPdfCurrency(snapshot.financials.netProfit, currency),
      sub:
        snapshot.financials.netMarginPct !== null
          ? `Net Margin: ${formatPdfPercent(snapshot.financials.netMarginPct)}`
          : 'Margin: Data unavailable',
    },
    {
      label: 'Units Sold (Period)',
      value:
        snapshot.financials.unitsSold !== null
          ? `${formatPdfNumber(snapshot.financials.unitsSold)} units`
          : 'Data unavailable',
      sub:
        snapshot.financials.returnedUnits !== null
          ? `Returns: ${formatPdfNumber(snapshot.financials.returnedUnits)} units`
          : 'No period volume',
    },
    {
      label: 'Latest ML Forecast Demand',
      value: snapshot.demandForecasts.available
        ? `${formatPdfNumber(snapshot.demandForecasts.items[0]?.totalPredictedDemand, 1)} units`
        : 'Data unavailable',
      sub: snapshot.demandForecasts.available
        ? `${snapshot.demandForecasts.items[0]?.modelLabel} (${snapshot.demandForecasts.items[0]?.horizonDays}d)`
        : 'No ML forecast run yet',
    },
  ];

  const cardW = (contentWidth - 6) / 3;
  const cardH = 19;
  kpiCards.forEach((card, idx) => {
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    const cx = margin + col * (cardW + 3);
    const cy = y + row * (cardH + 3);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(cx, cy, cardW, cardH, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, cx + 3, cy + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(card.value === 'Data unavailable' ? 148 : 15, card.value === 'Data unavailable' ? 163 : 23, card.value === 'Data unavailable' ? 184 : 42);
    doc.text(card.value, cx + 3, cy + 11.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    const subTrunc = card.sub.length > 34 ? `${card.sub.slice(0, 32)}..` : card.sub;
    doc.text(subTrunc, cx + 3, cy + 16.5);
  });

  y += cardH * 2 + 8;

  if (snapshot.financials.periodDataNote) {
    drawUnavailableNote(`Data Note: ${snapshot.financials.periodDataNote}`);
  }

  // AI Insights section at top for AI Insights Report
  if (snapshot.reportType === 'ai_insights') {
    drawSectionHeader('AI Strategic Synthesis & Grounded Interpretation', 'AI INSIGHTS');
    const wrappedAi = doc.splitTextToSize(snapshot.aiInsights.narrative, contentWidth - 4);
    ensureSpace(wrappedAi.length * 4.5 + 8);
    doc.setFillColor(239, 246, 255);
    doc.setDrawColor(191, 219, 254);
    doc.roundedRect(margin, y, contentWidth, wrappedAi.length * 4.4 + 6, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(30, 41, 59);
    doc.text(wrappedAi, margin + 3, y + 5);
    y += wrappedAi.length * 4.4 + 10;
  }

  // Sales Trends & Visual Charts
  drawSectionHeader('Sales & Demand Trends', 'HISTORICAL ACTUALS');
  drawRevenueTrendChart();

  // Best-Performing Products
  drawSectionHeader('Best-Performing Products', 'HISTORICAL PERIOD');
  if (snapshot.bestPerformingProducts.length > 0) {
    drawTopProductsChart();
    const prodLimit = snapshot.reportType === 'executive_summary' ? 5 : 8;
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      head: [['SKU', 'Product Name', 'Category', 'Units', 'Net Revenue', 'Contrib. Profit', 'Margin %']],
      body: snapshot.bestPerformingProducts.slice(0, prodLimit).map((p) => [
        p.sku,
        p.name,
        p.category,
        formatPdfNumber(p.unitsSold),
        formatPdfCurrency(p.netRevenue, currency),
        formatPdfCurrency(p.contributionProfit, currency),
        formatPdfPercent(p.marginPct),
      ]),
      styles: { fontSize: 7.8, cellPadding: 2.2 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 7;
  } else {
    drawUnavailableNote('Best-performing product breakdown: Data unavailable for the selected period.');
  }

  // Demand Forecasting Results
  drawSectionHeader('Demand Forecasting & Model Accuracy', 'ML FORECASTS');
  if (snapshot.demandForecasts.available) {
    if (snapshot.demandForecasts.evaluation) {
      const ev = snapshot.demandForecasts.evaluation;
      ensureSpace(10);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(51, 65, 85);
      doc.text(
        `Model: ${snapshot.demandForecasts.activeModelName || 'Forecast Model'} (${snapshot.demandForecasts.computeEngineLabel || 'ML Engine'}) | Held-out Test (${ev.testCount} pts): MAE=${ev.mae}, RMSE=${ev.rmse}, WAPE=${ev.wape}%, R2=${ev.r2 !== null ? ev.r2 : 'Data unavailable'}`,
        margin,
        y,
      );
      y += 6;
    }
    const fLimit = snapshot.reportType === 'executive_summary' ? 4 : 8;
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      head: [['Product', 'Horizon', 'Predicted Demand', 'Expected Revenue', 'Model Engine', 'Generated']],
      body: snapshot.demandForecasts.items.slice(0, fLimit).map((f) => [
        f.productName,
        `${f.horizonDays}d (${f.horizonType})`,
        `${formatPdfNumber(f.totalPredictedDemand, 1)} units`,
        formatPdfCurrency(f.expectedRevenue, currency),
        f.modelLabel,
        f.generatedAt,
      ]),
      styles: { fontSize: 7.8, cellPadding: 2.2 },
      headStyles: { fillColor: [29, 78, 216], textColor: 255 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 7;
  } else {
    drawUnavailableNote('Demand forecasting results: Data unavailable (no forecast runs persisted yet).');
  }

  // Dynamic Pricing Recommendations
  drawSectionHeader('Dynamic Pricing Recommendations', 'SYSTEM RECOMMENDATIONS');
  if (snapshot.pricingRecommendations.available) {
    const pLimit = snapshot.reportType === 'executive_summary' ? 4 : 8;
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      head: [['Product', 'Current Price', 'Recommended Price', 'Est. Margin %', 'Elasticity', 'Method', 'Status']],
      body: snapshot.pricingRecommendations.items.slice(0, pLimit).map((r) => [
        r.productName,
        formatPdfCurrency(r.currentPrice, currency),
        formatPdfCurrency(r.recommendedPrice, currency),
        formatPdfPercent(r.expectedMarginPct),
        r.priceElasticity !== null ? String(r.priceElasticity) : 'Data unavailable',
        r.pricingMethod,
        r.approvalStatus,
      ]),
      styles: { fontSize: 7.6, cellPadding: 2.1 },
      headStyles: { fillColor: [15, 23, 42], textColor: 255 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 7;
  } else {
    drawUnavailableNote('Dynamic pricing recommendations: Data unavailable.');
  }

  // Inventory Alerts
  drawSectionHeader('Inventory Alerts & Stock Health', 'OPERATIONAL STATUS');
  if (snapshot.inventoryAlerts.available) {
    ensureSpace(8);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(
      `Tracked SKUs: ${snapshot.inventoryAlerts.productsWithInventory} | Units on Hand: ${formatPdfNumber(snapshot.inventoryAlerts.totalTrackedUnits)} | Low-Stock Alerts: ${formatPdfNumber(snapshot.inventoryAlerts.lowStockCount)} | Overstock Alerts: ${formatPdfNumber(snapshot.inventoryAlerts.overstockCount)}`,
      margin,
      y,
    );
    y += 5;

    if (snapshot.inventoryAlerts.items.length > 0) {
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [['SKU', 'Product', 'On Hand', 'Min Stock', 'Days Left', 'Suggested Reorder', 'Status']],
        body: snapshot.inventoryAlerts.items.slice(0, 8).map((i) => [
          i.sku,
          i.name,
          formatPdfNumber(i.currentInventory),
          formatPdfNumber(i.minStockLevel),
          i.daysRemaining !== null ? `${i.daysRemaining}d` : 'Data unavailable',
          i.recommendedReorderQty !== null ? formatPdfNumber(i.recommendedReorderQty) : 'Data unavailable',
          i.status.replace('_', ' '),
        ]),
        styles: { fontSize: 7.8, cellPadding: 2.1 },
        headStyles: { fillColor: [180, 83, 9], textColor: 255 },
        alternateRowStyles: { fillColor: [255, 251, 235] },
      });
      y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 7;
    } else {
      y += 3;
    }
  } else {
    drawUnavailableNote('Inventory alerts: Data unavailable (inventory stock counts not entered).');
  }

  // Customer Segmentation & Competitor Pricing (Detailed + AI Insights, summary note in Executive)
  if (snapshot.reportType !== 'executive_summary') {
    drawSectionHeader('Customer Segmentation Insights', 'CUSTOMER ANALYTICS');
    if (snapshot.customerSegmentation.available && snapshot.customerSegmentation.segments.length > 0) {
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [['Segment', 'Customers', 'Avg Recency (d)', 'Avg Frequency', 'Total Spend']],
        body: snapshot.customerSegmentation.segments.map((s) => [
          s.segment,
          formatPdfNumber(s.customerCount),
          s.avgRecencyDays !== null ? String(s.avgRecencyDays) : 'Data unavailable',
          s.avgFrequency !== null ? String(s.avgFrequency) : 'Data unavailable',
          formatPdfCurrency(s.totalMonetary, currency),
        ]),
        styles: { fontSize: 7.8, cellPadding: 2.1 },
        headStyles: { fillColor: [15, 23, 42], textColor: 255 },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 7;
    } else {
      drawUnavailableNote('Customer segmentation insights: Data unavailable.');
    }

    drawSectionHeader('Competitor Pricing Insights', 'MARKET BENCHMARKS');
    if (snapshot.competitorPricing.available) {
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [['Product', 'Competitor', 'Your Price', 'Competitor Price', 'Variance %', 'Observed']],
        body: snapshot.competitorPricing.items.map((c) => [
          c.productName,
          c.competitorName,
          formatPdfCurrency(c.yourPrice, currency),
          formatPdfCurrency(c.competitorPrice, currency),
          `${c.priceDiffPct > 0 ? '+' : ''}${c.priceDiffPct}%`,
          c.observedAt,
        ]),
        styles: { fontSize: 7.8, cellPadding: 2.1 },
        headStyles: { fillColor: [15, 23, 42], textColor: 255 },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 7;
    } else {
      drawUnavailableNote('Competitor pricing insights: Data unavailable.');
    }
  } else {
    drawSectionHeader('Customer & Competitor Snapshot', 'MARKET CONTEXT');
    ensureSpace(12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    const custTxt = snapshot.customerSegmentation.available
      ? `Tracked Customers: ${snapshot.customerSegmentation.totalCustomers} across ${snapshot.customerSegmentation.segments.length} segment(s).`
      : 'Customer segmentation: Data unavailable.';
    const compTxt = snapshot.competitorPricing.available
      ? `Tracked Competitor Benchmarks: ${snapshot.competitorPricing.items.length} price observation(s).`
      : 'Competitor pricing insights: Data unavailable.';
    doc.text(`${custTxt}  |  ${compTxt}`, margin, y);
    y += 8;
  }

  // Risks, Opportunities & Actionable Recommendations
  drawSectionHeader('Business Risks & Opportunities', 'RISK & GROWTH');
  ensureSpace(14);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(185, 28, 28);
  doc.text('Identified Risks:', margin, y);
  y += 4.5;
  drawBulletList(snapshot.risks, [220, 38, 38]);

  ensureSpace(10);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(4, 120, 87);
  doc.text('Identified Opportunities:', margin, y);
  y += 4.5;
  drawBulletList(snapshot.opportunities, [16, 185, 129]);

  drawSectionHeader('Actionable Recommendations', 'NEXT STEPS');
  drawBulletList(snapshot.recommendations, [29, 78, 216]);

  // Pagination & Footer across all pages
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(margin, pageHeight - 13, pageWidth - margin, pageHeight - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `MarginLens BI · ${snapshot.business.name} · Grounded Business Intelligence Report`,
      margin,
      pageHeight - 8,
    );
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - margin, pageHeight - 8, { align: 'right' });
  }

  const pdfBuffer = Buffer.from(doc.output('arraybuffer'));
  const pdfSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  return { pdfBuffer, pdfSha256, pageCount };
}
