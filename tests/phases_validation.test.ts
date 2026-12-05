import http from 'http';
import * as XLSX from 'xlsx';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/index.ts';
import { datasetUploads } from '../src/db/schema.ts';
import { createServer } from '../server.ts';
import {
  inspectDataset,
  suggestColumnMapping,
  validateAndAdaptDataset,
} from '../src/server/dataset/engine.ts';

const hasDbEnv = Boolean(
  process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_PASSWORD && process.env.SQL_DB_NAME,
);

function buildCsvBuffer(headers: string[], rows: Array<Array<string | number>>): Buffer {
  const lines = [headers.join(','), ...rows.map((r) => r.join(','))];
  return Buffer.from(lines.join('\n'), 'utf8');
}

function buildXlsxBuffer(headers: string[], rows: Array<Array<string | number>>): Buffer {
  const aoa = [headers, ...rows];
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Sales');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

function generateDates(count: number, startIso = '2026-01-01'): string[] {
  const start = new Date(`${startIso}T00:00:00Z`).getTime();
  return Array.from({ length: count }, (_, i) =>
    new Date(start + i * 86400000).toISOString().slice(0, 10),
  );
}

describe('Phase 2 & 3: Universal Dataset Formats (A, B, C, D in CSV & XLSX) and 11-Field Quality Report', () => {
  it('detects and validates Dataset A (Product, Price, Quantity, Date) in XLSX', () => {
    const dates = generateDates(25);
    const rows = dates.map((d, i) => [
      i % 2 === 0 ? 'Wireless Mouse' : 'Mechanical Keyboard',
      i % 3 === 0 ? 450 : i % 3 === 1 ? 500 : 560,
      10 + (i % 5),
      d,
    ]);
    const xlsxBuf = buildXlsxBuffer(['Product', 'Price', 'Quantity', 'Date'], rows);
    const inspected = inspectDataset(xlsxBuf, 'dataset_a.xlsx');
    expect(inspected.fileFormat).toBe('xlsx');
    expect(inspected.suggestedMapping.product_name).toBe('Product');
    expect(inspected.suggestedMapping.unit_price).toBe('Price');
    expect(inspected.suggestedMapping.quantity).toBe('Quantity');
    expect(inspected.suggestedMapping.transaction_date).toBe('Date');

    const res = validateAndAdaptDataset(
      inspected.rawRows,
      inspected.suggestedMapping,
      inspected.detectedColumns,
    );
    expect(res.compatibilityStatus).toBe('partially_compatible');
    expect(res.supportedFeatures).toContain('demand_forecasting');
    expect(res.supportedFeatures).toContain('price_elasticity_estimation');
    expect(res.supportedFeatures).not.toContain('profitability_analysis');
    expect(res.qualityReport.originalRecordCount).toBe(25);
    expect(res.qualityReport.validRecordCount).toBe(25);
    expect(res.qualityReport.invalidRecordCount).toBe(0);
    expect(res.qualityReport.detectedColumnTypes.length).toBe(4);
    expect(res.qualityReport.availableAnalyticalModules.length).toBeGreaterThan(0);
    expect(res.qualityReport.missingInformation.length).toBeGreaterThan(0);
  });

  it('detects and validates Dataset B (Item_Name, Selling_Price, Units_Sold, Order_Date) in XLSX', () => {
    const dates = generateDates(20);
    const rows = dates.map((d, i) => ['Cotton Kurta', 1200 + (i % 3) * 150, 4 + (i % 4), d]);
    const xlsxBuf = buildXlsxBuffer(
      ['Item_Name', 'Selling_Price', 'Units_Sold', 'Order_Date'],
      rows,
    );
    const inspected = inspectDataset(xlsxBuf, 'dataset_b.xlsx');
    expect(inspected.suggestedMapping.product_name).toBe('Item_Name');
    expect(inspected.suggestedMapping.unit_price).toBe('Selling_Price');
    expect(inspected.suggestedMapping.quantity).toBe('Units_Sold');
    expect(inspected.suggestedMapping.transaction_date).toBe('Order_Date');

    const res = validateAndAdaptDataset(
      inspected.rawRows,
      inspected.suggestedMapping,
      inspected.detectedColumns,
    );
    expect(res.normalizedRows.length).toBe(20);
    expect(res.supportedFeatures).toContain('demand_forecasting');
  });

  it('detects and derives unit_price cleanly for Dataset C (Product_ID, Revenue, Units, Transaction_Date)', () => {
    const dates = generateDates(22);
    const rows = dates.map((d, i) => {
      const units = 5 + (i % 4);
      const price = 200 + (i % 3) * 25;
      return [`SKU-${(i % 2) + 1}`, units * price, units, d];
    });
    const csvBuf = buildCsvBuffer(['Product_ID', 'Revenue', 'Units', 'Transaction_Date'], rows);
    const inspected = inspectDataset(csvBuf, 'dataset_c.csv');
    expect(inspected.suggestedMapping.product_id).toBe('Product_ID');
    expect(inspected.suggestedMapping.total_revenue).toBe('Revenue');
    expect(inspected.suggestedMapping.quantity).toBe('Units');
    expect(inspected.suggestedMapping.transaction_date).toBe('Transaction_Date');

    const res = validateAndAdaptDataset(
      inspected.rawRows,
      inspected.suggestedMapping,
      inspected.detectedColumns,
    );
    expect(res.normalizedRows.length).toBe(22);
    expect(res.normalizedRows[0].unitPrice).toBe(200);
    expect(res.supportedFeatures).toContain('demand_forecasting');
    expect(res.supportedFeatures).toContain('price_elasticity_estimation');
  });

  it('adapts Dataset D (Customer_ID, Product_Category, Purchase_Amount, Order_Date) without forcing unit pricing', () => {
    const dates = generateDates(20);
    const rows = dates.map((d, i) => [
      `CUST-${(i % 6) + 1}`,
      i % 2 === 0 ? 'Apparel' : 'Footwear',
      1500 + i * 75,
      d,
    ]);
    const csvBuf = buildCsvBuffer(
      ['Customer_ID', 'Product_Category', 'Purchase_Amount', 'Order_Date'],
      rows,
    );
    const inspected = inspectDataset(csvBuf, 'dataset_d.csv');
    expect(inspected.suggestedMapping.customer_id).toBe('Customer_ID');
    expect(inspected.suggestedMapping.category).toBe('Product_Category');
    expect(inspected.suggestedMapping.total_revenue).toBe('Purchase_Amount');
    expect(inspected.suggestedMapping.transaction_date).toBe('Order_Date');

    const res = validateAndAdaptDataset(
      inspected.rawRows,
      inspected.suggestedMapping,
      inspected.detectedColumns,
    );
    expect(res.compatibilityStatus).toBe('partially_compatible');
    expect(res.normalizedRows.length).toBe(20);
    expect(res.supportedFeatures).toContain('historical_sales_analysis');
    expect(res.supportedFeatures).toContain('customer_segmentation');
    expect(res.supportedFeatures).toContain('revenue_forecasting');
    expect(res.supportedFeatures).not.toContain('price_elasticity_estimation');
    expect(res.supportedFeatures).not.toContain('dynamic_pricing');
    expect(res.supportedFeatures).not.toContain('inventory_forecasting');
    expect(res.supportedFeatures).not.toContain('profitability_analysis');
  });

  it('produces all 11 required Data Quality Report fields including unmapped columns and missing cells', () => {
    const csvBuf = buildCsvBuffer(
      ['Product', 'Price', 'Quantity', 'Date', 'Extra_Notes'],
      [
        ['Item1', 100, 3, '2026-01-01', 'ok'],
        ['Item1', 100, 3, '2026-01-01', 'ok'], // duplicate
        ['Item2', -5, 2, '2026-01-02', ''], // invalid price + missing Extra_Notes
        ['Item3', 120, 4, 'bad-date', 'note'], // invalid date
      ],
    );
    const inspected = inspectDataset(csvBuf, 'quality.csv');
    const res = validateAndAdaptDataset(
      inspected.rawRows,
      inspected.suggestedMapping,
      inspected.detectedColumns,
    );
    const qr = res.qualityReport;
    expect(qr.originalRecordCount).toBe(4);
    expect(qr.validRecordCount).toBe(1);
    expect(qr.invalidRecordCount).toBe(2);
    expect(qr.duplicateCount).toBe(1);
    expect(qr.missingValueCount).toBe(1);
    expect(qr.detectedColumnTypes.length).toBe(5);
    expect(qr.mappedColumns.product_name).toBe('Product');
    expect(qr.unmappedColumns).toEqual(['Extra_Notes']);
    expect(qr.compatibilityStatus).toBe('insufficient_data');
    expect(Array.isArray(qr.availableAnalyticalModules)).toBe(true);
    expect(Array.isArray(qr.missingInformation)).toBe(true);
  });
});

describe.skipIf(!hasDbEnv)('Phases 1, 4, 5 & 6: Persistent Staging, ML Validation, Dynamic Pricing & 13-Module Integration', () => {
  let server: http.Server;
  let baseUrl = '';
  let tokenA = '';
  let tokenB = '';
  let bizId = 0;

  const startServerInstance = async () => {
    const app = await createServer();
    return new Promise<{ srv: http.Server; url: string }>((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => {
        const addr = srv.address() as { port: number };
        resolve({ srv, url: `http://127.0.0.1:${addr.port}` });
      });
    });
  };

  beforeAll(async () => {
    const started = await startServerInstance();
    server = started.srv;
    baseUrl = started.url;

    const suffix = Date.now();
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `phase_a_${suffix}@test.local`,
        password: 'StrongPassword123!',
        displayName: 'Phase Tester A',
      }),
    });
    tokenA = (await regA.json()).token;

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `phase_b_${suffix}@test.local`,
        password: 'StrongPassword123!',
        displayName: 'Phase Tester B',
      }),
    });
    tokenB = (await regB.json()).token;

    const bizRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: `Integration Corp ${suffix}`,
        category: 'Electronics',
        currency: 'INR',
        minSellingPrice: 100,
        maxSellingPrice: 5000,
        targetProfitMargin: 15,
        maxDiscountPct: 25,
      }),
    });
    bizId = (await bizRes.json()).business.id;
  }, 30000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Phase 1: preserves >50 uploaded rows across server restart, blocks unauthorized access, blocks duplicate ingestion, and cleans up expired uploads', async () => {
    // Build an 85-row CSV (> 50-row preview!) with non-standard headers to verify manual mapping + complete row preservation
    const dates = generateDates(45, '2026-01-01');
    const rows: Array<Array<string | number>> = [];
    for (let i = 0; i < 85; i++) {
      const sku = i % 2 === 0 ? 'SKU-ALPHA' : 'SKU-BETA';
      const item = i % 2 === 0 ? 'Alpha Earbuds' : 'Beta Charger';
      const price = sku === 'SKU-ALPHA' ? 800 + (i % 5) * 80 : 400 + (i % 4) * 50;
      const qty = Math.max(2, Math.round(28 * Math.pow(price / 800, -1.5)));
      const cust = `C-${(i % 7) + 1}`;
      const cost = sku === 'SKU-ALPHA' ? 420 : 210;
      const inv = sku === 'SKU-ALPHA' ? 180 : 120;
      rows.push([
        sku,
        item,
        'Audio',
        dates[i % 45],
        price,
        qty,
        cust,
        `INV-${1000 + i}`,
        cost,
        inv,
      ]);
    }
    const csvBuf = buildCsvBuffer(
      ['Col_SKU', 'Col_Item', 'Col_Cat', 'Col_Day', 'Col_Price', 'Col_Units', 'Col_Buyer', 'Col_Bill', 'Col_Cost', 'Col_Stock'],
      rows,
    );

    const fd = new FormData();
    fd.append('businessId', String(bizId));
    fd.append('name', '85-Row Custom Headers');
    fd.append('file', new Blob([new Uint8Array(csvBuf)], { type: 'text/csv' }), 'custom_85.csv');

    const upRes = await fetch(`${baseUrl}/api/datasets/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: fd,
    });
    expect(upRes.status).toBe(201);
    const upData = await upRes.json();
    expect(upData.uploadId).toBeTruthy();
    expect(upData.uploadStatus).toBe('staged');
    expect(upData.dataset.rowCount).toBe(85);
    expect(upData.qualityReport.originalRecordCount).toBe(85);

    // Unauthorized User B must NOT be allowed to validate or ingest User A's uploadId
    const unauthVal = await fetch(`${baseUrl}/api/datasets/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ businessId: bizId, uploadId: upData.uploadId }),
    });
    expect(unauthVal.status).toBe(403);

    // Simulate FULL SERVER RESTART by closing server and spinning up a brand new Express server instance
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const restarted = await startServerInstance();
    server = restarted.srv;
    baseUrl = restarted.url;

    // Verify staged upload survives restart and preserves all 85 rows
    const stagedListRes = await fetch(`${baseUrl}/api/datasets/staged?businessId=${bizId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(stagedListRes.status).toBe(200);
    const stagedList = await stagedListRes.json();
    expect(stagedList.staged.some((s: any) => s.uploadId === upData.uploadId && s.totalRows === 85)).toBe(true);

    // Apply manual column mapping after restart
    const manualMapping = {
      product_id: 'Col_SKU',
      product_name: 'Col_Item',
      category: 'Col_Cat',
      transaction_date: 'Col_Day',
      unit_price: 'Col_Price',
      quantity: 'Col_Units',
      customer_id: 'Col_Buyer',
      invoice_no: 'Col_Bill',
      cost: 'Col_Cost',
      inventory: 'Col_Stock',
    };

    const valRes = await fetch(`${baseUrl}/api/datasets/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: bizId,
        uploadId: upData.uploadId,
        columnMapping: manualMapping,
      }),
    });
    expect(valRes.status).toBe(200);
    const valData = await valRes.json();
    expect(valData.uploadStatus).toBe('validated');
    expect(valData.qualityReport.originalRecordCount).toBe(85);
    expect(valData.qualityReport.validRecordCount).toBe(85);
    expect(valData.compatibilityStatus).toBe('fully_compatible');

    // Ingest all 85 rows
    const ingestRes = await fetch(`${baseUrl}/api/datasets/map-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: bizId,
        uploadId: upData.uploadId,
        columnMapping: manualMapping,
      }),
    });
    expect(ingestRes.status).toBe(200);
    const ingestData = await ingestRes.json();
    expect(ingestData.uploadStatus).toBe('ingested');
    expect(ingestData.ingestStats.salesInserted).toBe(85);
    expect(ingestData.ingestStats.productsProcessed).toBe(2);
    expect(ingestData.ingestStats.customersProcessed).toBe(7);

    // Prevent duplicate ingestion of same uploadId
    const dupIngestRes = await fetch(`${baseUrl}/api/datasets/map-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: bizId,
        uploadId: upData.uploadId,
        columnMapping: manualMapping,
      }),
    });
    expect(dupIngestRes.status).toBe(409);

    // Prevent duplicate upload of identical file checksum
    const fdDup = new FormData();
    fdDup.append('businessId', String(bizId));
    fdDup.append('file', new Blob([new Uint8Array(csvBuf)], { type: 'text/csv' }), 'custom_85_copy.csv');
    const dupUpRes = await fetch(`${baseUrl}/api/datasets/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: fdDup,
    });
    expect(dupUpRes.status).toBe(409);

    // Expiration & cleanup test on a second temporary staged upload
    const tempCsv = buildCsvBuffer(
      ['Product', 'Price', 'Quantity', 'Date'],
      [['Temp Item', 100, 1, '2026-02-01']],
    );
    const fdTemp = new FormData();
    fdTemp.append('businessId', String(bizId));
    fdTemp.append('file', new Blob([new Uint8Array(tempCsv)], { type: 'text/csv' }), 'expiring.csv');
    const tempUp = await (
      await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: fdTemp,
      })
    ).json();

    await db
      .update(datasetUploads)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(datasetUploads.uploadId, tempUp.uploadId));

    const cleanRes = await fetch(`${baseUrl}/api/datasets/staged/cleanup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ businessId: bizId }),
    });
    expect(cleanRes.status).toBe(200);
    const cleanData = await cleanRes.json();
    expect(cleanData.cleanedCount).toBeGreaterThanOrEqual(1);

    const expiredRetry = await fetch(`${baseUrl}/api/datasets/map-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ businessId: bizId, uploadId: tempUp.uploadId }),
    });
    expect(expiredRetry.status).toBe(410);
  }, 40000);

  it('Phase 4, 5 & 6: trains & compares real ML models honestly, compares >=3 candidate prices across products without mutating prices, and verifies all 13 modules', async () => {
    // Phase 4: Train Random Forest, Gradient Boosting, Ridge Regression, Seasonal Naive + test xgboost fallback honesty
    const trainedModels: Array<{ algorithm: string; mae: number; wape: number; impl: string }> = [];
    for (const algo of [
      'random_forest',
      'gradient_boosting',
      'time_series_regression',
      'seasonal_naive',
      'xgboost',
    ] as const) {
      const trRes = await fetch(`${baseUrl}/api/models/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ businessId: bizId, algorithm: algo }),
      });
      expect(trRes.status).toBe(201);
      const trData = await trRes.json();
      expect(trData.evaluation.validationMethod).toBe('chronological_split_70_15_15');
      expect(trData.evaluation.mae).toBeGreaterThanOrEqual(0);
      expect(trData.evaluation.baselineMae).toBeGreaterThanOrEqual(0);

      if (algo === 'xgboost') {
        // Must NEVER falsely label TS engine as official XGBoost
        expect(trData.model.algorithm).toBe('gradient_boosting');
        expect(trData.model.modelName).not.toContain('XGBOOST');
        expect(trData.implementationName.toLowerCase()).toContain('gradient boosting');
      }

      trainedModels.push({
        algorithm: trData.model.algorithm,
        mae: trData.evaluation.mae,
        wape: trData.evaluation.wape,
        impl: trData.implementationName,
      });
    }
    expect(trainedModels.length).toBe(5);

    // K-Means++ Customer Segmentation on ingested DB transactions
    const segRes = await fetch(`${baseUrl}/api/customers/segments?businessId=${bizId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(segRes.status).toBe(200);
    const segData = await segRes.json();
    expect(segData.insufficientDataReason).toBeNull();
    expect(segData.customers.length).toBe(7);
    expect(segData.segments.length).toBeGreaterThanOrEqual(1);
    expect(segData.algorithmImplementation).toContain('K-Means++');

    // Phase 5: Dynamic Pricing Validation across multiple products with >=3 candidate prices + simulation immutability
    const prodsRes = await fetch(`${baseUrl}/api/products?businessId=${bizId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const prodList = (await prodsRes.json()).products;
    expect(prodList.length).toBe(2);

    // Record competitor prices for both products
    for (const p of prodList) {
      await fetch(`${baseUrl}/api/competitors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          businessId: bizId,
          competitorName: 'MarketRival',
          productId: p.id,
          competitorPrice: Number((p.currentPrice * 0.96).toFixed(2)),
        }),
      });
    }

    for (const p of prodList) {
      const priceBefore = p.currentPrice;
      const optRes = await fetch(`${baseUrl}/api/pricing/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          businessId: bizId,
          productId: p.id,
          objective: 'maximize_profit',
          horizonDays: 14,
          includeGeminiExplanation: false,
        }),
      });
      expect(optRes.status).toBe(201);
      const optData = await optRes.json();
      expect(optData.recommendation.approvalStatus).toBe('pending');
      expect(Array.isArray(optData.candidateComparisons)).toBe(true);
      expect(optData.candidateComparisons.length).toBeGreaterThanOrEqual(3);

      for (const cand of optData.candidateComparisons) {
        expect(typeof cand.currentPrice).toBe('number');
        expect(typeof cand.candidatePrice).toBe('number');
        expect(cand.estimatedDemand).not.toBeNull();
        expect(cand.expectedRevenue).not.toBeNull();
        expect(cand.expectedContributionProfit).not.toBeNull();
        expect(cand.expectedMarginPct).not.toBeNull();
        expect(cand.constraintsApplied).toBeDefined();
        expect(cand.reliability).toBeTruthy();
      }

      // Run What-If Simulation & Promotion Simulation and verify actual product price NEVER mutates
      const simRes = await fetch(`${baseUrl}/api/pricing/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          businessId: bizId,
          productId: p.id,
          proposedPrice: priceBefore * 1.15,
          alternativePrice: priceBefore * 0.9,
        }),
      });
      expect(simRes.status).toBe(200);

      const promoRes = await fetch(`${baseUrl}/api/promotions/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ businessId: bizId, productId: p.id, discountPct: 12 }),
      });
      expect(promoRes.status).toBe(200);

      const afterProds = (
        await (
          await fetch(`${baseUrl}/api/products?businessId=${bizId}`, {
            headers: { Authorization: `Bearer ${tokenA}` },
          })
        ).json()
      ).products;
      const updatedP = afterProds.find((item: any) => item.id === p.id);
      expect(updatedP.currentPrice).toBe(priceBefore);
    }

    // Phase 6: Verify remaining integrated modules against the same consistent DB
    const fcAllRes = await fetch(`${baseUrl}/api/forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ businessId: bizId, productId: null, horizonType: 'daily' }),
    });
    expect(fcAllRes.status).toBe(201);
    const fcAllData = await fcAllRes.json();
    expect(fcAllData.forecast.totalPredictedDemand).toBeGreaterThan(0);

    await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ businessId: bizId, category: 'Rent', amount: 2500 }),
    });

    await fetch(`${baseUrl}/api/inventory/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: bizId,
        productId: prodList[0].id,
        quantity: 25,
        movementType: 'restock',
      }),
    });

    const [
      dashRes,
      compGetRes,
      invGetRes,
      profGetRes,
      simHistRes,
      promoHistRes,
      modelEvalRes,
      repProfRes,
      repInvRes,
      repPriceRes,
      repFcRes,
      repCustRes,
      alertsRes,
    ] = await Promise.all([
      fetch(`${baseUrl}/api/dashboard?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/competitors?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/inventory?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/analytics/profitability?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/pricing/simulations?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/promotions?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/models/evaluation?businessId=${bizId}`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/reports?businessId=${bizId}&type=profitability`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/reports?businessId=${bizId}&type=inventory`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/reports?businessId=${bizId}&type=pricing`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/reports?businessId=${bizId}&type=forecasting`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/reports?businessId=${bizId}&type=customers`, { headers: { Authorization: `Bearer ${tokenA}` } }),
      fetch(`${baseUrl}/api/notifications/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ businessId: bizId }),
      }),
    ]);

    expect(dashRes.status).toBe(200);
    const dashData = await dashRes.json();
    expect(dashData.kpis.totalTransactions).toBe(85);
    expect(dashData.kpis.totalProducts).toBe(2);
    expect(dashData.kpis.hasCostData).toBe(true);

    expect(compGetRes.status).toBe(200);
    expect((await compGetRes.json()).comparisons.length).toBe(2);

    expect(invGetRes.status).toBe(200);
    expect((await invGetRes.json()).items.length).toBe(2);

    expect(profGetRes.status).toBe(200);
    const profData = await profGetRes.json();
    expect(profData.summary.overheadExpensesTotal).toBe(2500);
    expect(profData.summary.netProfit).not.toBeNull();

    expect(simHistRes.status).toBe(200);
    expect((await simHistRes.json()).simulations.length).toBe(2);

    expect(promoHistRes.status).toBe(200);
    expect((await promoHistRes.json()).promotions.length).toBe(2);

    expect(modelEvalRes.status).toBe(200);
    expect((await modelEvalRes.json()).evaluations.length).toBe(5);

    expect(repProfRes.status).toBe(200);
    expect(repInvRes.status).toBe(200);
    expect(repPriceRes.status).toBe(200);
    expect(repFcRes.status).toBe(200);
    expect(repCustRes.status).toBe(200);
    expect(alertsRes.status).toBe(200);
  }, 45000);

  it('Phase 1 & 2 edge cases: marks failed ingestion cleanly and adapts Dataset D (Customer_ID, Product_Category, Purchase_Amount, Order_Date) end-to-end', async () => {
    // 1. Failed / incompatible upload handling & retry recovery
    const badHeaderCsv = buildCsvBuffer(
      ['ColA', 'ColB', 'ColC', 'ColD'],
      [['Widget', 250, 4, '2026-02-01']],
    );
    const fdBad = new FormData();
    fdBad.append('businessId', String(bizId));
    fdBad.append('file', new Blob([new Uint8Array(badHeaderCsv)], { type: 'text/csv' }), 'unmapped_cols.csv');
    const badUpRes = await fetch(`${baseUrl}/api/datasets/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: fdBad,
    });
    expect(badUpRes.status).toBe(201);
    const badUp = await badUpRes.json();
    expect(badUp.compatibilityStatus).toBe('incompatible');

    const failIngestRes = await fetch(`${baseUrl}/api/datasets/map-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: bizId,
        uploadId: badUp.uploadId,
        columnMapping: { product_name: null, unit_price: null, quantity: null, transaction_date: null },
      }),
    });
    expect(failIngestRes.status).toBe(422);
    const failIngest = await failIngestRes.json();
    expect(failIngest.uploadStatus).toBe('failed');

    // Recover by applying valid manual mapping
    const recoverRes = await fetch(`${baseUrl}/api/datasets/map-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: bizId,
        uploadId: badUp.uploadId,
        columnMapping: {
          product_name: 'ColA',
          unit_price: 'ColB',
          quantity: 'ColC',
          transaction_date: 'ColD',
        },
      }),
    });
    expect(recoverRes.status).toBe(200);
    expect((await recoverRes.json()).uploadStatus).toBe('ingested');

    // 2. End-to-end Dataset D upload + ingestion in an isolated business workspace
    const bizDRes = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: `Dataset D Corp ${Date.now()}`,
        category: 'Fashion',
        currency: 'INR',
      }),
    });
    const bizDId = (await bizDRes.json()).business.id;

    const dates = generateDates(22, '2026-01-05');
    const rowsD = dates.map((d, i) => [
      `BUYER-${(i % 6) + 1}`,
      i % 2 === 0 ? 'Jackets' : 'Sneakers',
      1800 + i * 110,
      d,
    ]);
    const csvD = buildCsvBuffer(
      ['Customer_ID', 'Product_Category', 'Purchase_Amount', 'Order_Date'],
      rowsD,
    );
    const fdD = new FormData();
    fdD.append('businessId', String(bizDId));
    fdD.append('file', new Blob([new Uint8Array(csvD)], { type: 'text/csv' }), 'dataset_d_live.csv');
    const upD = await (
      await fetch(`${baseUrl}/api/datasets/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: fdD,
      })
    ).json();
    expect(upD.supportedFeatures).toContain('customer_segmentation');
    expect(upD.supportedFeatures).not.toContain('dynamic_pricing');

    const mapD = await fetch(`${baseUrl}/api/datasets/map-columns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ businessId: bizDId, uploadId: upD.uploadId }),
    });
    expect(mapD.status).toBe(200);
    const mapDData = await mapD.json();
    expect(mapDData.ingestStats.customersProcessed).toBe(6);

    const segD = await (
      await fetch(`${baseUrl}/api/customers/segments?businessId=${bizDId}`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      })
    ).json();
    expect(segD.customers.length).toBe(6);

    // Confirm pricing optimization refuses to fabricate pricing for category-only revenue schema
    const prodsD = (
      await (
        await fetch(`${baseUrl}/api/products?businessId=${bizDId}`, {
          headers: { Authorization: `Bearer ${tokenA}` },
        })
      ).json()
    ).products;
    const optD = await (
      await fetch(`${baseUrl}/api/pricing/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          businessId: bizDId,
          productId: prodsD[0].id,
          includeGeminiExplanation: false,
        }),
      })
    ).json();
    expect(optD.recommendation.pricingMethod).toBe('insufficient_data');
    expect(optD.recommendation.recommendedPrice).toBeNull();
  }, 30000);
});
