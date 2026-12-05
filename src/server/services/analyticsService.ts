import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  businesses,
  competitorPrices,
  expenses,
  forecasts,
  modelVersions,
  notifications,
  pricingRecommendations,
  products,
  sales,
} from '../../db/schema.ts';

export async function getOwnedBusiness(businessId: number, ownerUid: string) {
  try {
    const rows = await db
      .select()
      .from(businesses)
      .where(and(eq(businesses.id, businessId), eq(businesses.ownerUid, ownerUid)))
      .limit(1);
    return rows[0] || null;
  } catch (err) {
    console.error('Database error in getOwnedBusiness:', err);
    throw new Error('Failed to verify business workspace access.', { cause: err });
  }
}

export interface ProductProfitabilityRow {
  productId: number;
  sku: string;
  name: string;
  category: string;
  unitsSold: number;
  returnedUnits: number;
  grossRevenue: number;
  returnsAmount: number;
  netRevenue: number;
  procurementTotal: number | null;
  deliveryTotal: number;
  marketingTotal: number;
  warehousingTotal: number;
  commissionTotal: number;
  otherOpsTotal: number;
  grossProfit: number | null;
  contributionProfit: number | null;
  marginPct: number | null;
  breakEvenUnits: number | null;
  hasCostData: boolean;
}

export async function computeProfitabilityAnalytics(businessId: number) {
  const [prodRows, salesRows, expenseRows] = await Promise.all([
    db.select().from(products).where(eq(products.businessId, businessId)),
    db.select().from(sales).where(eq(sales.businessId, businessId)),
    db.select().from(expenses).where(eq(expenses.businessId, businessId)),
  ]);

  const prodMap = new Map(prodRows.map((p) => [p.id, p]));
  const agg = new Map<
    number,
    {
      unitsSold: number;
      returnedUnits: number;
      grossRevenue: number;
      returnsAmount: number;
    }
  >();

  for (const s of salesRows) {
    const cur = agg.get(s.productId) || {
      unitsSold: 0,
      returnedUnits: 0,
      grossRevenue: 0,
      returnsAmount: 0,
    };
    if (s.isReturn || s.quantity < 0) {
      cur.returnedUnits += Math.abs(s.quantity);
      cur.returnsAmount += Math.abs(s.totalRevenue);
    } else {
      cur.unitsSold += s.quantity;
      cur.grossRevenue += s.totalRevenue;
    }
    agg.set(s.productId, cur);
  }

  let totalGrossRevenue = 0;
  let totalReturns = 0;
  let totalProcurement = 0;
  let totalDelivery = 0;
  let totalMarketing = 0;
  let totalWarehousing = 0;
  let totalCommission = 0;
  let totalOtherProductOps = 0;
  let productsWithCostCount = 0;

  const productBreakdowns: ProductProfitabilityRow[] = prodRows.map((p) => {
    const s = agg.get(p.id) || {
      unitsSold: 0,
      returnedUnits: 0,
      grossRevenue: 0,
      returnsAmount: 0,
    };
    const netUnits = Math.max(0, s.unitsSold - s.returnedUnits);
    const netRev = Math.max(0, s.grossRevenue - s.returnsAmount);

    totalGrossRevenue += s.grossRevenue;
    totalReturns += s.returnsAmount;

    const hasCost = p.procurementCost !== null && p.procurementCost !== undefined;
    if (hasCost) productsWithCostCount++;

    const proc = hasCost ? (p.procurementCost ?? 0) * netUnits : null;
    const deliv = p.deliveryCost * netUnits;
    const mkt = p.marketingCost * netUnits;
    const wh = p.warehousingCost * netUnits;
    const comm = (p.platformCommissionPct / 100) * netRev;
    const other = p.otherExpenses * netUnits;

    if (proc !== null) totalProcurement += proc;
    totalDelivery += deliv;
    totalMarketing += mkt;
    totalWarehousing += wh;
    totalCommission += comm;
    totalOtherProductOps += other;

    const grossProfit = proc !== null ? netRev - proc : null;
    const contributionProfit =
      proc !== null ? netRev - proc - deliv - mkt - wh - comm - other : null;
    const marginPct =
      contributionProfit !== null && netRev > 0
        ? Number(((contributionProfit / netRev) * 100).toFixed(2))
        : null;

    const unitContributionMargin =
      hasCost && p.currentPrice > 0
        ? p.currentPrice * (1 - p.platformCommissionPct / 100) -
          (p.procurementCost ?? 0) -
          p.deliveryCost -
          p.warehousingCost -
          p.otherExpenses
        : null;

    const fixedMkt = p.marketingCost * Math.max(1, netUnits);
    const breakEvenUnits =
      unitContributionMargin !== null && unitContributionMargin > 0
        ? Math.ceil(fixedMkt / unitContributionMargin)
        : null;

    return {
      productId: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category,
      unitsSold: s.unitsSold,
      returnedUnits: s.returnedUnits,
      grossRevenue: Number(s.grossRevenue.toFixed(2)),
      returnsAmount: Number(s.returnsAmount.toFixed(2)),
      netRevenue: Number(netRev.toFixed(2)),
      procurementTotal: proc !== null ? Number(proc.toFixed(2)) : null,
      deliveryTotal: Number(deliv.toFixed(2)),
      marketingTotal: Number(mkt.toFixed(2)),
      warehousingTotal: Number(wh.toFixed(2)),
      commissionTotal: Number(comm.toFixed(2)),
      otherOpsTotal: Number(other.toFixed(2)),
      grossProfit: grossProfit !== null ? Number(grossProfit.toFixed(2)) : null,
      contributionProfit:
        contributionProfit !== null ? Number(contributionProfit.toFixed(2)) : null,
      marginPct,
      breakEvenUnits,
      hasCostData: hasCost,
    };
  });

  // Business-level overhead expenses from expenses table (not tied to per-unit product costs to avoid double counting)
  let overheadExpensesTotal = 0;
  const overheadByCategory: Record<string, number> = {};
  for (const e of expenseRows) {
    overheadExpensesTotal += e.amount;
    overheadByCategory[e.category] = (overheadByCategory[e.category] || 0) + e.amount;
  }

  const netRevenue = Number(Math.max(0, totalGrossRevenue - totalReturns).toFixed(2));
  const hasAnyCostData = productsWithCostCount > 0;
  const totalProductOpsCosts =
    totalDelivery + totalMarketing + totalWarehousing + totalCommission + totalOtherProductOps;
  const totalExpenses = Number(
    (totalProcurement + totalProductOpsCosts + overheadExpensesTotal).toFixed(2),
  );
  const grossProfit = hasAnyCostData
    ? Number((netRevenue - totalProcurement).toFixed(2))
    : null;
  const contributionProfit = hasAnyCostData
    ? Number((netRevenue - totalProcurement - totalProductOpsCosts).toFixed(2))
    : null;
  const netProfit = hasAnyCostData
    ? Number((netRevenue - totalExpenses).toFixed(2))
    : null;

  return {
    summary: {
      grossRevenue: Number(totalGrossRevenue.toFixed(2)),
      returnsAmount: Number(totalReturns.toFixed(2)),
      netRevenue,
      totalProcurement: hasAnyCostData ? Number(totalProcurement.toFixed(2)) : null,
      totalProductOpsCosts: Number(totalProductOpsCosts.toFixed(2)),
      overheadExpensesTotal: Number(overheadExpensesTotal.toFixed(2)),
      totalExpenses,
      grossProfit,
      contributionProfit,
      netProfit,
      netMarginPct:
        netProfit !== null && netRevenue > 0
          ? Number(((netProfit / netRevenue) * 100).toFixed(2))
          : null,
      hasCostData: hasAnyCostData,
      productsWithCostCount,
      totalProductsCount: prodRows.length,
    },
    expenseBreakdown: [
      ...(hasAnyCostData
        ? [{ name: 'Procurement (COGS)', value: Number(totalProcurement.toFixed(2)) }]
        : []),
      { name: 'Delivery & Logistics', value: Number(totalDelivery.toFixed(2)) },
      { name: 'Marketing', value: Number(totalMarketing.toFixed(2)) },
      { name: 'Warehousing', value: Number(totalWarehousing.toFixed(2)) },
      { name: 'Platform Commissions', value: Number(totalCommission.toFixed(2)) },
      { name: 'Other Product Ops', value: Number(totalOtherProductOps.toFixed(2)) },
      ...Object.entries(overheadByCategory).map(([name, value]) => ({
        name: `Overhead: ${name}`,
        value: Number(value.toFixed(2)),
      })),
    ].filter((item) => item.value > 0),
    productBreakdowns: productBreakdowns.sort((a, b) => b.netRevenue - a.netRevenue),
    overheadExpenses: expenseRows,
    limitations: hasAnyCostData
      ? productsWithCostCount < prodRows.length
        ? `${prodRows.length - productsWithCostCount} product(s) do not have procurement costs entered; their profit columns are marked unavailable.`
        : null
      : 'Procurement cost data is unavailable for current products. Add costs in Products to compute Gross, Contribution, and Net Profit.',
  };
}

export async function computeInventoryAnalytics(businessId: number) {
  const [prodRows, salesRows, forecastRows] = await Promise.all([
    db.select().from(products).where(eq(products.businessId, businessId)),
    db.select().from(sales).where(eq(sales.businessId, businessId)),
    db
      .select()
      .from(forecasts)
      .where(eq(forecasts.businessId, businessId))
      .orderBy(desc(forecasts.generatedAt)),
  ]);

  const now = Date.now();
  const thirtyDaysAgo = now - 30 * 86400000;

  const salesByProd = new Map<number, { recentUnits: number; totalUnits: number; daysSpan: Set<string> }>();
  for (const s of salesRows) {
    if (s.quantity <= 0) continue;
    const cur = salesByProd.get(s.productId) || {
      recentUnits: 0,
      totalUnits: 0,
      daysSpan: new Set<string>(),
    };
    cur.totalUnits += s.quantity;
    cur.daysSpan.add(s.transactionDate.toISOString().slice(0, 10));
    if (s.transactionDate.getTime() >= thirtyDaysAgo) {
      cur.recentUnits += s.quantity;
    }
    salesByProd.set(s.productId, cur);
  }

  const latestForecastByProd = new Map<number, number>();
  for (const f of forecastRows) {
    if (f.productId && !latestForecastByProd.has(f.productId) && f.horizonDays > 0) {
      latestForecastByProd.set(f.productId, f.totalPredictedDemand / f.horizonDays);
    }
  }

  const items = prodRows.map((p) => {
    const stat = salesByProd.get(p.id);
    const forecastDaily = latestForecastByProd.get(p.id);
    const historicalDaily =
      stat && stat.daysSpan.size > 0
        ? stat.totalUnits / Math.max(1, stat.daysSpan.size)
        : 0;
    const dailyDemand = forecastDaily !== undefined ? forecastDaily : historicalDaily;
    const demandSource =
      forecastDaily !== undefined
        ? 'ml_forecast'
        : historicalDaily > 0
          ? 'historical_velocity'
          : 'unavailable';

    const hasInventory = p.currentInventory !== null && p.currentInventory !== undefined;
    const stock = hasInventory ? p.currentInventory! : null;

    const daysRemaining =
      stock !== null && dailyDemand > 0.01 ? Number((stock / dailyDemand).toFixed(1)) : null;

    const reorderPoint =
      dailyDemand > 0 ? Math.ceil(dailyDemand * p.leadTimeDays + p.safetyStock) : p.minStockLevel;

    const recommendedReorderQty =
      stock !== null && dailyDemand > 0
        ? Math.max(0, reorderPoint - stock)
        : null;

    let status: 'healthy' | 'low_stock' | 'overstock' | 'no_inventory_data' = 'no_inventory_data';
    if (stock !== null) {
      if (stock <= p.minStockLevel || (daysRemaining !== null && daysRemaining <= p.leadTimeDays)) {
        status = 'low_stock';
      } else if (daysRemaining !== null && daysRemaining > 90) {
        status = 'overstock';
      } else {
        status = 'healthy';
      }
    }

    return {
      productId: p.id,
      sku: p.sku,
      name: p.name,
      category: p.category,
      currentInventory: stock,
      minStockLevel: p.minStockLevel,
      leadTimeDays: p.leadTimeDays,
      safetyStock: p.safetyStock,
      dailyDemand: Number(dailyDemand.toFixed(2)),
      demandSource,
      daysRemaining,
      reorderPoint,
      recommendedReorderQty,
      status,
    };
  });

  return {
    items,
    summary: {
      totalTrackedUnits: items.reduce((a, i) => a + (i.currentInventory ?? 0), 0),
      productsWithInventory: items.filter((i) => i.currentInventory !== null).length,
      lowStockCount: items.filter((i) => i.status === 'low_stock').length,
      overstockCount: items.filter((i) => i.status === 'overstock').length,
      reorderRequiredCount: items.filter((i) => (i.recommendedReorderQty ?? 0) > 0).length,
    },
  };
}

export async function generateBusinessAlerts(businessId: number, targetMarginPct: number) {
  const [inv, prof, models, compPrices, prodRows] = await Promise.all([
    computeInventoryAnalytics(businessId),
    computeProfitabilityAnalytics(businessId),
    db
      .select()
      .from(modelVersions)
      .where(and(eq(modelVersions.businessId, businessId), eq(modelVersions.isActive, true))),
    db.select().from(competitorPrices).where(eq(competitorPrices.businessId, businessId)),
    db.select().from(products).where(eq(products.businessId, businessId)),
  ]);

  const toInsert: Array<{
    businessId: number;
    productId: number | null;
    alertType: string;
    severity: string;
    title: string;
    message: string;
  }> = [];

  for (const item of inv.items) {
    if (item.status === 'low_stock') {
      toInsert.push({
        businessId,
        productId: item.productId,
        alertType: 'low_stock',
        severity: 'critical',
        title: `Low stock alert: ${item.name}`,
        message: `Current stock is ${item.currentInventory} units (${item.daysRemaining ?? 'N/A'} days remaining vs ${item.leadTimeDays}-day lead time). Recommended reorder: ${item.recommendedReorderQty ?? item.minStockLevel} units.`,
      });
    } else if (item.status === 'overstock') {
      toInsert.push({
        businessId,
        productId: item.productId,
        alertType: 'overstock',
        severity: 'warning',
        title: `Overstock warning: ${item.name}`,
        message: `Current stock (${item.currentInventory} units) exceeds 90 days of projected demand (${item.daysRemaining} days remaining). Consider targeted margin-safe promotion.`,
      });
    }
  }

  for (const p of prof.productBreakdowns) {
    if (p.hasCostData && p.marginPct !== null && p.marginPct < targetMarginPct && p.unitsSold > 0) {
      toInsert.push({
        businessId,
        productId: p.productId,
        alertType: 'low_margin',
        severity: p.marginPct < 0 ? 'critical' : 'warning',
        title: `Low profit margin: ${p.name}`,
        message: `Contribution margin is ${p.marginPct}% (below target ${targetMarginPct}%). Review procurement cost or run Pricing Optimization.`,
      });
    }
  }

  for (const m of models) {
    if (m.driftStatus === 'warning' || m.driftStatus === 'critical') {
      toInsert.push({
        businessId,
        productId: null,
        alertType: 'model_drift',
        severity: m.driftStatus === 'critical' ? 'critical' : 'warning',
        title: `Demand drift detected on ${m.modelName}`,
        message: `Drift z-score is ${m.driftScore}. Recent demand shifted significantly from training baseline; retrain candidate models with recent transactions.`,
      });
    }
  }

  const prodMap = new Map(prodRows.map((p) => [p.id, p]));
  for (const cp of compPrices) {
    const prod = prodMap.get(cp.productId);
    if (prod && prod.currentPrice > 0 && cp.competitorPrice < prod.currentPrice * 0.9) {
      toInsert.push({
        businessId,
        productId: prod.id,
        alertType: 'competitor_undercut',
        severity: 'warning',
        title: `Competitor price undercut on ${prod.name}`,
        message: `${cp.sourceLabel} recorded ${cp.competitorPrice} vs your price ${prod.currentPrice} (${(((prod.currentPrice - cp.competitorPrice) / prod.currentPrice) * 100).toFixed(1)}% lower).`,
      });
    }
  }

  // Clear older auto-generated unread alerts of same type before inserting fresh scan
  if (toInsert.length > 0) {
    await db
      .delete(notifications)
      .where(and(eq(notifications.businessId, businessId), eq(notifications.isRead, false)));
    await db.insert(notifications).values(toInsert.slice(0, 25));
  }

  return toInsert.length;
}
