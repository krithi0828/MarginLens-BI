import http from 'http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '../server.ts';
import { resolveReportPeriod } from '../src/server/services/smartReportService.ts';

const hasDbEnv = Boolean(
  process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_PASSWORD && process.env.SQL_DB_NAME,
);

describe('Smart Business Report Period Validation', () => {
  it('resolves 7d, 30d, 90d, and valid custom date ranges accurately', () => {
    const fixedNow = new Date('2026-06-15T12:00:00.000Z');
    const p7 = resolveReportPeriod({ periodType: '7d', now: fixedNow });
    const p30 = resolveReportPeriod({ periodType: '30d', now: fixedNow });
    const p90 = resolveReportPeriod({ periodType: '90d', now: fixedNow });
    const pCustom = resolveReportPeriod({
      periodType: 'custom',
      startDate: '2026-04-01',
      endDate: '2026-04-30',
    });

    expect(p7.startDateStr).toBe('2026-06-08');
    expect(p30.startDateStr).toBe('2026-05-16');
    expect(p90.startDateStr).toBe('2026-03-17');
    expect(pCustom.startDateStr).toBe('2026-04-01');
    expect(pCustom.endDateStr).toBe('2026-04-30');
  });

  it('rejects invalid periodType or reversed custom dates', () => {
    expect(() => resolveReportPeriod({ periodType: '365d' })).toThrow();
    expect(() =>
      resolveReportPeriod({
        periodType: 'custom',
        startDate: '2026-05-20',
        endDate: '2026-05-01',
      }),
    ).toThrow();
  });
});

describe.skipIf(!hasDbEnv)('Smart Business Report E2E: PDF Generation, Data Integrity & Auth', () => {
  let server: http.Server;
  let baseUrl = '';

  let tokenA = '';
  let emailA = '';
  let tokenB = '';
  let richBizId = 0;
  let sparseBizId = 0;
  let generatedReportId = 0;

  beforeAll(async () => {
    const app = await createServer();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const suffix = Date.now();
    emailA = `report_owner_${suffix}@example.com`;

    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: emailA,
        password: 'StrongPassword123!',
        displayName: 'Report Owner A',
      }),
    });
    expect(regA.status).toBe(201);
    tokenA = (await regA.json()).token;

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `report_other_${suffix}@example.com`,
        password: 'StrongPassword123!',
        displayName: 'Other User B',
      }),
    });
    expect(regB.status).toBe(201);
    tokenB = (await regB.json()).token;

    // Create rich business workspace + sparse workspace
    const createRich = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: `Rich Analytics Corp ${suffix}`,
        category: 'Electronics',
        currency: 'INR',
        targetProfitMargin: 25,
      }),
    });
    expect(createRich.status).toBe(201);
    richBizId = (await createRich.json()).business.id;

    const createSparse = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: `Empty Workspace ${suffix}`,
        category: 'Retail',
        currency: 'USD',
      }),
    });
    expect(createSparse.status).toBe(201);
    sparseBizId = (await createSparse.json()).business.id;

    const skuCode = `RPT-SKU-${suffix}`;
    // Seed real product, recent sales (last 16 days), expenses, competitor price, forecast, pricing recommendation
    const prodRes = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        sku: skuCode,
        name: 'Smart Telemetry Hub',
        category: 'IoT',
        currentPrice: 1200,
        procurementCost: 520,
        deliveryCost: 40,
        marketingCost: 30,
        warehousingCost: 15,
        platformCommissionPct: 5,
        currentInventory: 8,
        minStockLevel: 15,
      }),
    });
    expect(prodRes.status).toBe(201);
    const prodId = (await prodRes.json()).product.id;

    // Ingest 16 days of recent sales so forecasting & trends have genuine period data
    const nowMs = Date.now();
    const events = Array.from({ length: 16 }, (_, i) => ({
      sku: skuCode,
      unitPrice: i % 2 === 0 ? 1200 : 1120,
      quantity: i % 2 === 0 ? 6 : 8,
      transactionDate: new Date(nowMs - (15 - i) * 86400000).toISOString(),
      channel: 'Direct Web',
    }));
    const sRes = await fetch(`${baseUrl}/api/integrations/sync-sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        events,
      }),
    });
    expect(sRes.status).toBe(200);

    const expRes = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        category: 'Cloud Hosting',
        description: 'Analytics server costs',
        amount: 4500,
        expenseDate: new Date().toISOString(),
      }),
    });
    expect(expRes.status).toBe(201);

    // Add competitor benchmark
    const compRes = await fetch(`${baseUrl}/api/competitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        productId: prodId,
        competitorName: 'RivalStore',
        competitorPrice: 999,
      }),
    });
    expect(compRes.status).toBe(201);

    // Train model, run real forecast & pricing recommendation
    const trainRes = await fetch(`${baseUrl}/api/models/train`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        productId: prodId,
        algorithm: 'gradient_boosting',
        forceActivate: true,
      }),
    });
    expect(trainRes.status).toBe(201);

    const fcRes = await fetch(`${baseUrl}/api/forecast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        productId: prodId,
        horizonDays: 7,
      }),
    });
    expect(fcRes.status).toBe(201);

    const optRes = await fetch(`${baseUrl}/api/pricing/optimize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        productId: prodId,
        objective: 'maximize_profit',
      }),
    });
    expect(optRes.status).toBe(201);
  }, 45000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('generates all 3 report types and valid periods with real PDF binaries', async () => {
    const cases = [
      { reportType: 'executive_summary', periodType: '7d' },
      { reportType: 'detailed_business', periodType: '30d' },
      { reportType: 'ai_insights', periodType: '90d' },
      {
        reportType: 'detailed_business',
        periodType: 'custom',
        startDate: new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10),
        endDate: new Date().toISOString().slice(0, 10),
      },
    ];

    for (const c of cases) {
      const genRes = await fetch(`${baseUrl}/api/reports/smart/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ businessId: richBizId, ...c }),
      });
      expect(genRes.status).toBe(201);
      const genData = await genRes.json();
      expect(genData.report.reportType).toBe(c.reportType);
      expect(genData.report.periodType).toBe(c.periodType);
      expect(genData.report.pageCount).toBeGreaterThanOrEqual(1);
      expect(genData.report.reportSnapshot.financials.totalRevenue).toBeGreaterThan(0);
      expect(genData.report.reportSnapshot.bestPerformingProducts.length).toBeGreaterThan(0);
      expect(genData.report.reportSnapshot.competitorPricing.available).toBe(true);
      expect(genData.report.recipientEmail).toBe(emailA);

      generatedReportId = genData.report.id;

      const pdfRes = await fetch(`${baseUrl}/api/reports/smart/${generatedReportId}/pdf?download=1`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toContain('application/pdf');
      const buf = Buffer.from(await pdfRes.arrayBuffer());
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(buf.length).toBeGreaterThan(1500);
      const pdfText = buf.toString('latin1');
      expect(pdfText).toContain('MarginLens BI');
      expect(pdfText).toContain('Smart Telemetry Hub');
      expect(pdfText).toContain('Page 1 of');
    }

    // Reject invalid custom range
    const badRange = await fetch(`${baseUrl}/api/reports/smart/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: richBizId,
        reportType: 'executive_summary',
        periodType: 'custom',
        startDate: '2026-06-20',
        endDate: '2026-06-01',
      }),
    });
    expect(badRange.status).toBe(400);
  }, 30000);

  it('marks unavailable data honestly (null / Data unavailable) instead of fabricating zeros', async () => {
    const genSparse = await fetch(`${baseUrl}/api/reports/smart/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        businessId: sparseBizId,
        reportType: 'detailed_business',
        periodType: '30d',
      }),
    });
    expect(genSparse.status).toBe(201);
    const { report } = await genSparse.json();
    expect(report.reportSnapshot.financials.isHistoricalPeriodAvailable).toBe(false);
    expect(report.reportSnapshot.financials.totalRevenue).toBeNull();
    expect(report.reportSnapshot.financials.totalExpenses).toBeNull();
    expect(report.reportSnapshot.financials.grossProfit).toBeNull();
    expect(report.reportSnapshot.financials.netProfit).toBeNull();
    expect(report.reportSnapshot.demandForecasts.available).toBe(false);
    expect(report.reportSnapshot.inventoryAlerts.available).toBe(false);
    expect(report.reportSnapshot.competitorPricing.available).toBe(false);
    expect(report.reportSnapshot.salesTrends).toEqual([]);

    const pdfRes = await fetch(`${baseUrl}/api/reports/smart/${report.id}/pdf`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(pdfRes.status).toBe(200);
    const buf = Buffer.from(await pdfRes.arrayBuffer());
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const sparsePdfText = buf.toString('latin1');
    expect(sparsePdfText).toContain('Data unavailable');
    expect(sparsePdfText).toContain('Sales trend chart omitted');
  });

  it('enforces cross-user authorization across report generation, history, and PDF retrieval', async () => {
    const genForbidden = await fetch(`${baseUrl}/api/reports/smart/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ businessId: richBizId, reportType: 'executive_summary', periodType: '7d' }),
    });
    expect(genForbidden.status).toBe(403);

    const histForbidden = await fetch(`${baseUrl}/api/reports/smart/history?businessId=${richBizId}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(histForbidden.status).toBe(403);

    const pdfForbidden = await fetch(`${baseUrl}/api/reports/smart/${generatedReportId}/pdf`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(pdfForbidden.status).toBe(403);
  });

  it('persists full report history in PostgreSQL', async () => {
    const histRes = await fetch(`${baseUrl}/api/reports/smart/history?businessId=${richBizId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(histRes.status).toBe(200);
    const histData = await histRes.json();
    expect(histData.reports.length).toBeGreaterThanOrEqual(1);
    const r = histData.reports.find((item: any) => item.id === generatedReportId);
    expect(r).toBeDefined();
    expect(r.pageCount).toBeGreaterThanOrEqual(1);
  });
});
