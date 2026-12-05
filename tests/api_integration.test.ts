import http from 'http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '../server.ts';

const hasDbEnv = Boolean(
  process.env.SQL_HOST && process.env.SQL_USER && process.env.SQL_PASSWORD && process.env.SQL_DB_NAME,
);

describe.skipIf(!hasDbEnv)('End-to-End API, PostgreSQL Persistence & Business Isolation', () => {
  let server: http.Server;
  let baseUrl = '';
  let tokenA = '';
  let tokenB = '';
  let bizAId = 0;
  let productId = 0;
  let recId = 0;

  beforeAll(async () => {
    const app = await createServer();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  }, 30000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('registers, logs in, and creates isolated business workspaces', async () => {
    const suffix = Date.now();
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `owner_a_${suffix}@test.local`,
        password: 'StrongPassword123!',
        displayName: 'Owner A',
      }),
    });
    expect(regA.status).toBe(201);
    const dataA = await regA.json();
    tokenA = dataA.token;

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `owner_b_${suffix}@test.local`,
        password: 'StrongPassword123!',
        displayName: 'Owner B',
      }),
    });
    expect(regB.status).toBe(201);
    tokenB = (await regB.json()).token;

    const createBiz = await fetch(`${baseUrl}/api/businesses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        name: `Test Retail ${suffix}`,
        category: 'Retail',
        currency: 'INR',
      }),
    });
    expect(createBiz.status).toBe(201);
    bizAId = (await createBiz.json()).business.id;

    // Business isolation check: User B must be forbidden from accessing User A's workspace
    const crossRead = await fetch(`${baseUrl}/api/products?businessId=${bizAId}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(crossRead.status).toBe(403);
  }, 20000);

  it('validates product CRUD, loads UCI dataset, trains ML model, forecasts, and enforces approval for price updates', async () => {
    // Reject invalid price
    const badProd = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        businessId: bizAId,
        sku: 'BAD-1',
        name: 'Bad Product',
        currentPrice: -10,
      }),
    });
    expect(badProd.status).toBe(400);

    // Load UCI Online Retail II
    const loadUci = await fetch(`${baseUrl}/api/datasets/load-uci`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ businessId: bizAId }),
    });
    expect(loadUci.status).toBe(201);

    const prodsResp = await fetch(`${baseUrl}/api/products?businessId=${bizAId}`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const prodsData = await prodsResp.json();
    expect(prodsData.products.length).toBeGreaterThanOrEqual(6);
    productId = prodsData.products[0].id;
    const originalPrice = prodsData.products[0].currentPrice;

    // Add procurement cost & inventory to enable full profitability & inventory analytics
    await fetch(`${baseUrl}/api/products/${productId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        procurementCost: Number((originalPrice * 0.45).toFixed(2)),
        currentInventory: 200,
      }),
    });

    // Train XGBoost model
    const trainResp = await fetch(`${baseUrl}/api/models/train`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ businessId: bizAId, algorithm: 'xgboost' }),
    });
    expect(trainResp.status).toBe(201);

    // Generate Forecast
    const fcResp = await fetch(`${baseUrl}/api/forecast`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ businessId: bizAId, productId, horizonType: 'daily' }),
    });
    expect(fcResp.status).toBe(201);

    // Run Pricing Optimization (must remain pending and NOT auto-mutate product price)
    const optResp = await fetch(`${baseUrl}/api/pricing/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({
        businessId: bizAId,
        productId,
        objective: 'maximize_profit',
        includeGeminiExplanation: false,
      }),
    });
    expect(optResp.status).toBe(201);
    const optData = await optResp.json();
    recId = optData.recommendation.id;
    expect(optData.recommendation.approvalStatus).toBe('pending');

    // Approve recommendation -> price updates only after approval
    if (optData.recommendation.recommendedPrice !== null) {
      const approveResp = await fetch(`${baseUrl}/api/pricing/recommendations/${recId}/decision`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ decision: 'approved' }),
      });
      expect(approveResp.status).toBe(200);
      const approved = await approveResp.json();
      expect(approved.updatedProduct.currentPrice).toBe(optData.recommendation.recommendedPrice);
    }

    // Verify profitability, inventory, customer segments, simulation, and reports endpoints
    const [profRes, invRes, custRes, simRes, repRes] = await Promise.all([
      fetch(`${baseUrl}/api/analytics/profitability?businessId=${bizAId}`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      fetch(`${baseUrl}/api/inventory?businessId=${bizAId}`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      fetch(`${baseUrl}/api/customers/segments?businessId=${bizAId}`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      fetch(`${baseUrl}/api/pricing/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({ businessId: bizAId, productId, proposedPrice: originalPrice * 1.1 }),
      }),
      fetch(`${baseUrl}/api/reports?businessId=${bizAId}&type=profitability`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
    ]);

    expect(profRes.status).toBe(200);
    expect(invRes.status).toBe(200);
    expect(custRes.status).toBe(200);
    expect(simRes.status).toBe(200);
    expect(repRes.status).toBe(200);
  }, 30000);
});
