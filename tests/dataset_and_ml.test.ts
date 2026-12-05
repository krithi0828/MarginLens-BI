import { describe, expect, it } from 'vitest';
import {
  inspectDataset,
  suggestColumnMapping,
  validateAndAdaptDataset,
} from '../src/server/dataset/engine.ts';
import { buildUciOnlineRetailIICsvBuffer } from '../src/server/dataset/uciRetailLoader.ts';
import {
  aggregateSalesToDailySeries,
  estimateLogLogElasticity,
  generateRecursiveForecast,
  optimizeProductPrice,
  segmentCustomersKMeans,
  trainAndEvaluateForecastModel,
} from '../src/server/ml/engine.ts';

describe('Universal Dataset Adaptation Engine', () => {
  it('recognizes semantically equivalent column names across different schemas', () => {
    const mapA = suggestColumnMapping(['Product', 'Price', 'Quantity', 'Date']);
    expect(mapA.product_name).toBe('Product');
    expect(mapA.unit_price).toBe('Price');
    expect(mapA.quantity).toBe('Quantity');
    expect(mapA.transaction_date).toBe('Date');

    const mapB = suggestColumnMapping([
      'Item_Name',
      'Selling_Price',
      'Units_Sold',
      'Order_Date',
      'Customer_ID',
      'Unit_Cost',
    ]);
    expect(mapB.product_name).toBe('Item_Name');
    expect(mapB.unit_price).toBe('Selling_Price');
    expect(mapB.quantity).toBe('Units_Sold');
    expect(mapB.transaction_date).toBe('Order_Date');
    expect(mapB.customer_id).toBe('Customer_ID');
    expect(mapB.cost).toBe('Unit_Cost');
  });

  it('rejects empty datasets and missing required columns cleanly', () => {
    const emptyRes = validateAndAdaptDataset([], {});
    expect(emptyRes.compatibilityStatus).toBe('incompatible');
    expect(emptyRes.normalizedRows.length).toBe(0);

    const missingColRes = validateAndAdaptDataset(
      [{ Item: 'Widget', Price: 100 }],
      { product_name: 'Item', unit_price: 'Price', quantity: null, transaction_date: null },
    );
    expect(missingColRes.compatibilityStatus).toBe('incompatible');
    expect(missingColRes.supportedFeatures.length).toBe(0);
  });

  it('detects and filters duplicates, negative prices, zero quantities, and invalid dates', () => {
    const csv = Buffer.from(
      [
        'SKU,Product,Price,Quantity,Date',
        'S1,Item A,100,5,2026-01-01',
        'S1,Item A,100,5,2026-01-01', // duplicate
        'S2,Item B,-20,3,2026-01-02', // negative price
        'S3,Item C,50,0,2026-01-03', // zero quantity
        'S4,Item D,50,2,not-a-date', // invalid date
      ].join('\n'),
      'utf8',
    );
    const inspected = inspectDataset(csv, 'edge_cases.csv');
    const validated = validateAndAdaptDataset(inspected.rawRows, inspected.suggestedMapping);

    expect(validated.qualityReport.duplicateRowsCount).toBe(1);
    expect(validated.qualityReport.invalidPriceCount).toBe(1);
    expect(validated.qualityReport.zeroOrInvalidQtyCount).toBe(1);
    expect(validated.qualityReport.invalidDateCount).toBe(1);
    expect(validated.normalizedRows.length).toBe(1);
  });

  it('validates genuine UCI Online Retail II structure without fabricating costs or inventory', () => {
    const uciBuf = buildUciOnlineRetailIICsvBuffer();
    const inspected = inspectDataset(uciBuf, 'uci.csv');
    const validated = validateAndAdaptDataset(inspected.rawRows, inspected.suggestedMapping);

    expect(validated.normalizedRows.length).toBeGreaterThan(300);
    expect(validated.supportedFeatures).toContain('demand_forecasting');
    expect(validated.supportedFeatures).toContain('customer_segmentation');
    expect(validated.supportedFeatures).not.toContain('profitability_analysis');
    expect(validated.supportedFeatures).not.toContain('inventory_forecasting');
    expect(validated.qualityReport.returnRowsCount).toBeGreaterThan(0);
  });
});

describe('ML Demand Forecasting, Elasticity, Pricing & Segmentation', () => {
  const buildSeries = (days = 45) => {
    const rows: Array<{ date: Date; quantity: number; unitPrice: number; isPromotion: boolean }> = [];
    const start = new Date('2026-01-01T00:00:00Z');
    for (let i = 0; i < days; i++) {
      const dt = new Date(start.getTime() + i * 86400000);
      const price = i % 3 === 0 ? 90 : i % 3 === 1 ? 100 : 115;
      const qty = Math.round(40 * Math.pow(price / 100, -1.6) + (i % 7 === 0 ? 5 : 0));
      rows.push({ date: dt, quantity: qty, unitPrice: price, isPromotion: price < 100 });
    }
    return aggregateSalesToDailySeries(rows);
  };

  it('refuses training when fewer than 14 daily records exist', () => {
    const shortSeries = buildSeries(10);
    expect(() => trainAndEvaluateForecastModel(shortSeries, 'xgboost')).toThrow(/Insufficient/);
  });

  it('trains and evaluates RF, XGBoost, GBDT, Ridge, and Seasonal Naive chronologically and generates forecasts', () => {
    const series = buildSeries(50);
    for (const algo of [
      'xgboost',
      'random_forest',
      'gradient_boosting',
      'time_series_regression',
      'seasonal_naive',
    ] as const) {
      const trained = trainAndEvaluateForecastModel(series, algo);
      expect(trained.trainCount).toBeGreaterThan(0);
      expect(trained.metrics.mae).toBeGreaterThanOrEqual(0);
      expect(trained.metrics.wape).toBeGreaterThanOrEqual(0);

      const fc = generateRecursiveForecast(series, trained.modelArtifact, 'daily');
      const future = fc.filter((p) => p.isForecast);
      expect(future.length).toBe(14);
      expect(future[0].lowerBound).not.toBeNull();
    }
  });

  it('estimates log-log elasticity reliably when price varies and refuses when price is constant', () => {
    const varied = Array.from({ length: 18 }, (_, i) => {
      const price = 80 + (i % 5) * 15;
      const quantity = Math.round(50 * Math.pow(price / 100, -1.5));
      return { price, quantity };
    });
    const est = estimateLogLogElasticity(varied);
    expect(est.reliable).toBe(true);
    expect(est.elasticity).toBeLessThan(-1.0);

    const constantPrice = Array.from({ length: 18 }, () => ({ price: 100, quantity: 20 }));
    const constEst = estimateLogLogElasticity(constantPrice);
    expect(constEst.reliable).toBe(false);
    expect(constEst.elasticity).toBeNull();
  });

  it('respects pricing & inventory constraints and refuses optimization when both elasticity and costs are missing', () => {
    const varied = Array.from({ length: 20 }, (_, i) => {
      const price = 85 + (i % 4) * 15;
      return { price, quantity: Math.round(45 * Math.pow(price / 100, -1.6)) };
    });

    const opt = optimizeProductPrice({
      currentPrice: 100,
      procurementCost: 45,
      deliveryCost: 5,
      marketingCost: 5,
      warehousingCost: 2,
      platformCommissionPct: 5,
      otherExpenses: 0,
      currentInventory: 120,
      avgDailyDemand: 30,
      horizonDays: 14,
      minSellingPrice: 80,
      maxSellingPrice: 160,
      targetProfitMarginPct: 20,
      maxDiscountPct: 20,
      competitorPrices: [105],
      objective: 'maximize_profit',
      priceDemandPoints: varied,
    });
    expect(opt.recommendedPrice).not.toBeNull();
    expect(opt.recommendedPrice!).toBeGreaterThanOrEqual(80);
    expect(opt.recommendedPrice!).toBeLessThanOrEqual(160);
    expect(opt.expectedDemand!).toBeLessThanOrEqual(120);

    const missingBoth = optimizeProductPrice({
      currentPrice: 100,
      procurementCost: null,
      deliveryCost: 0,
      marketingCost: 0,
      warehousingCost: 0,
      platformCommissionPct: 0,
      otherExpenses: 0,
      currentInventory: null,
      avgDailyDemand: 10,
      horizonDays: 14,
      minSellingPrice: 10,
      maxSellingPrice: 500,
      targetProfitMarginPct: 20,
      maxDiscountPct: 20,
      competitorPrices: [],
      objective: 'maximize_profit',
      priceDemandPoints: [{ price: 100, quantity: 10 }],
    });
    expect(missingBoth.pricingMethod).toBe('insufficient_data');
    expect(missingBoth.recommendedPrice).toBeNull();
  });

  it('segments >= 5 customers with K-Means++ RFM and rejects < 5 customers', () => {
    const tooFew = segmentCustomersKMeans([
      { customerId: 1, externalCustomerId: 'C1', recencyDays: 5, frequency: 3, monetary: 500 },
    ]);
    expect(tooFew.insufficientDataReason).not.toBeNull();

    const enough = segmentCustomersKMeans([
      { customerId: 1, externalCustomerId: 'C1', recencyDays: 2, frequency: 12, monetary: 5500 },
      { customerId: 2, externalCustomerId: 'C2', recencyDays: 5, frequency: 9, monetary: 4200 },
      { customerId: 3, externalCustomerId: 'C3', recencyDays: 10, frequency: 4, monetary: 1200 },
      { customerId: 4, externalCustomerId: 'C4', recencyDays: 35, frequency: 2, monetary: 600 },
      { customerId: 5, externalCustomerId: 'C5', recencyDays: 75, frequency: 1, monetary: 180 },
      { customerId: 6, externalCustomerId: 'C6', recencyDays: 90, frequency: 1, monetary: 120 },
    ]);
    expect(enough.insufficientDataReason).toBeNull();
    expect(enough.clustered.length).toBe(6);
  });
});
