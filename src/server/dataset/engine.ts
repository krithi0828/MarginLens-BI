import Papa from 'papaparse';
import * as XLSX from 'xlsx';

export type CanonicalField =
  | 'product_id'
  | 'product_name'
  | 'category'
  | 'transaction_date'
  | 'unit_price'
  | 'quantity'
  | 'total_revenue'
  | 'customer_id'
  | 'invoice_no'
  | 'country'
  | 'cost'
  | 'inventory'
  | 'lead_time'
  | 'promotion'
  | 'channel';

export const CANONICAL_FIELDS: CanonicalField[] = [
  'product_id',
  'product_name',
  'category',
  'transaction_date',
  'unit_price',
  'quantity',
  'total_revenue',
  'customer_id',
  'invoice_no',
  'country',
  'cost',
  'inventory',
  'lead_time',
  'promotion',
  'channel',
];

const SYNONYM_MAP: Record<CanonicalField, string[]> = {
  product_id: ['stockcode', 'stock_code', 'sku', 'product_id', 'item_id', 'item_code', 'product_code', 'upc', 'asin', 'barcode', 'code'],
  product_name: ['description', 'product_name', 'product', 'item_name', 'item', 'title', 'sku_name', 'dish_name', 'menu_item', 'goods', 'merchandise'],
  category: ['category', 'department', 'product_category', 'item_category', 'group', 'product_group', 'section', 'type'],
  transaction_date: ['invoicedate', 'invoice_date', 'date', 'order_date', 'transaction_date', 'sale_date', 'timestamp', 'created_at', 'bill_date', 'datetime'],
  unit_price: ['unitprice', 'unit_price', 'price', 'selling_price', 'sale_price', 'rate', 'mrp', 'item_price', 'retail_price'],
  quantity: ['quantity', 'units_sold', 'qty', 'units', 'volume', 'sold_qty', 'order_qty', 'count', 'items_sold'],
  total_revenue: ['revenue', 'total_revenue', 'purchase_amount', 'amount', 'total_amount', 'sales', 'total_sales', 'order_total', 'gross_sales', 'line_total', 'spend', 'net_sales'],
  customer_id: ['customerid', 'customer_id', 'client_id', 'buyer_id', 'member_id', 'customer', 'account_id', 'cust_id'],
  invoice_no: ['invoiceno', 'invoice', 'invoice_no', 'order_id', 'transaction_id', 'receipt_no', 'bill_no', 'order_no'],
  country: ['country', 'region', 'city', 'location', 'market', 'territory', 'state'],
  cost: ['cost', 'unit_cost', 'procurement_cost', 'cogs', 'purchase_price', 'wholesale_cost', 'buying_price', 'cost_price'],
  inventory: ['inventory', 'stock', 'current_stock', 'stock_level', 'on_hand', 'qty_available', 'current_inventory', 'available_stock'],
  lead_time: ['lead_time', 'lead_time_days', 'supplier_lead_time', 'delivery_days'],
  promotion: ['promotion', 'is_promo', 'promo', 'discount', 'discount_pct', 'on_sale', 'promo_flag'],
  channel: ['channel', 'sales_channel', 'platform', 'source', 'store', 'marketplace'],
};

export interface DetectedColumn {
  name: string;
  inferredType: 'date' | 'numeric' | 'integer' | 'boolean' | 'string';
  sampleValues: string[];
  missingCount: number;
}

export interface QualityReport {
  originalRecordCount: number;
  validRecordCount: number;
  invalidRecordCount: number;
  duplicateCount: number;
  missingValueCount: number;
  detectedColumnTypes: Array<{ name: string; inferredType: string; missingCount: number }>;
  mappedColumns: Record<string, string>;
  unmappedColumns: string[];
  compatibilityStatus: CompatibilityStatus;
  availableAnalyticalModules: string[];
  missingInformation: string[];
  // Backwards-compatible summary fields
  totalRows: number;
  validRows: number;
  missingValuesByColumn: Record<string, number>;
  duplicateRowsCount: number;
  invalidPriceCount: number;
  zeroOrInvalidQtyCount: number;
  returnRowsCount: number;
  invalidDateCount: number;
  missingProductCount: number;
  dateRange: { min: string | null; max: string | null };
  uniqueProducts: number;
  uniqueCustomers: number;
  priceVariationCV: number;
  issues: string[];
}

export type CompatibilityStatus =
  | 'fully_compatible'
  | 'partially_compatible'
  | 'insufficient_data'
  | 'incompatible';

export interface DatasetInspectionResult {
  fileFormat: string;
  rowCount: number;
  detectedColumns: DetectedColumn[];
  suggestedMapping: Record<CanonicalField, string | null>;
  rawRows: Array<Record<string, unknown>>;
}

export interface NormalizedTransactionRow {
  productSku: string;
  productName: string;
  category: string;
  transactionDate: Date;
  unitPrice: number;
  quantity: number;
  isReturn: boolean;
  totalRevenue: number;
  customerId: string | null;
  invoiceNo: string | null;
  country: string | null;
  unitCost: number | null;
  inventoryLevel: number | null;
  leadTimeDays: number | null;
  isPromotion: boolean;
  discountPct: number;
  channel: string;
}

export interface ValidationAndAdaptationResult {
  compatibilityStatus: CompatibilityStatus;
  supportedFeatures: string[];
  limitations: string[];
  qualityReport: QualityReport;
  preprocessingLog: string[];
  normalizedRows: NormalizedTransactionRow[];
}

function normalizeHeader(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function decodeCsvBuffer(buffer: Buffer): string {
  // Handle UTF-16LE / UTF-16BE BOM from Excel exports
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le').replace(/^\uFEFF/, '');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buffer.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    return swapped.toString('utf16le').replace(/^\uFEFF/, '');
  }
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

export function parseUploadedBuffer(
  buffer: Buffer,
  fileName: string,
): { rows: Array<Record<string, unknown>>; fileFormat: string } {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (ext === 'csv') {
    const text = decodeCsvBuffer(buffer);
    if (!text.trim()) {
      throw new Error('CSV file is empty.');
    }

    const parseOpts = (delimiter?: string): Papa.ParseResult<Record<string, unknown>> =>
      Papa.parse<Record<string, unknown>>(text, {
        header: true,
        ...(delimiter ? { delimiter } : {}),
        skipEmptyLines: 'greedy',
        dynamicTyping: false,
        transformHeader: (h) => h.replace(/^\uFEFF/, '').trim(),
      });

    let parsed = parseOpts();
    const fields = parsed.meta?.fields || [];
    if (fields.length === 1 && fields[0].includes(';')) {
      parsed = parseOpts(';');
    } else if (fields.length === 1 && fields[0].includes('\t')) {
      parsed = parseOpts('\t');
    }

    if (parsed.errors.length > 0 && parsed.data.length === 0) {
      throw new Error(`CSV parse failed: ${parsed.errors[0].message}`);
    }

    const cleanedRows = parsed.data
      .map((row) => {
        if ('__parsed_extra' in row) {
          const { __parsed_extra: _extra, ...rest } = row as Record<string, unknown> & {
            __parsed_extra?: unknown;
          };
          return rest;
        }
        return row;
      })
      .filter((row) => Object.values(row).some((v) => v !== null && v !== undefined && String(v).trim() !== ''));

    return { rows: cleanedRows, fileFormat: 'csv' };
  }

  if (ext === 'xlsx' || ext === 'xls') {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      throw new Error('Excel workbook contains no worksheets.');
    }
    let rows: Array<Record<string, unknown>> = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;
      const parsed = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: false,
      });
      if (parsed.length > 0) {
        rows = parsed;
        break;
      }
    }
    return { rows, fileFormat: ext };
  }

  throw new Error(`Unsupported file format ".${ext}". Supported formats: CSV, XLSX, XLS.`);
}

export function parseFlexibleDate(val: unknown): Date | null {
  if (val instanceof Date && !isNaN(val.getTime())) return val;
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (!s) return null;

  // Handle ISO & standard formats
  const direct = new Date(s);
  if (!isNaN(direct.getTime()) && direct.getFullYear() >= 1990 && direct.getFullYear() <= 2100) {
    return direct;
  }

  // Handle DD/MM/YYYY HH:mm or DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmy) {
    const day = parseInt(dmy[1], 10);
    const month = parseInt(dmy[2], 10) - 1;
    let year = parseInt(dmy[3], 10);
    if (year < 100) year += 2000;
    const hour = dmy[4] ? parseInt(dmy[4], 10) : 0;
    const min = dmy[5] ? parseInt(dmy[5], 10) : 0;
    const sec = dmy[6] ? parseInt(dmy[6], 10) : 0;
    const d = new Date(year, month, day, hour, min, sec);
    if (!isNaN(d.getTime()) && d.getMonth() === month && d.getDate() === day) {
      return d;
    }
  }
  return null;
}

export function parseNumeric(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val === null || val === undefined) return null;
  const cleaned = String(val)
    .trim()
    .replace(/[₹$€£,\s]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function inferColumnType(values: unknown[]): DetectedColumn['inferredType'] {
  const nonEmpty = values.filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
  if (nonEmpty.length === 0) return 'string';
  const sample = nonEmpty.slice(0, 50);

  let numCount = 0;
  let intCount = 0;
  let dateCount = 0;
  let boolCount = 0;

  for (const v of sample) {
    const s = String(v).trim().toLowerCase();
    if (['true', 'false', 'yes', 'no'].includes(s)) boolCount++;
    const n = parseNumeric(v);
    if (n !== null) {
      numCount++;
      if (Number.isInteger(n)) intCount++;
    } else if (parseFlexibleDate(v) !== null) {
      dateCount++;
    }
  }

  const threshold = sample.length * 0.7;
  if (boolCount >= threshold) return 'boolean';
  if (intCount >= threshold) return 'integer';
  if (numCount >= threshold) return 'numeric';
  if (dateCount >= threshold) return 'date';
  return 'string';
}

export function suggestColumnMapping(headers: string[]): Record<CanonicalField, string | null> {
  const mapping = {} as Record<CanonicalField, string | null>;
  const usedHeaders = new Set<string>();

  for (const field of CANONICAL_FIELDS) {
    mapping[field] = null;
  }

  // Pass 1: Exact normalized synonym matches across all canonical fields
  for (const field of CANONICAL_FIELDS) {
    const synonyms = SYNONYM_MAP[field];
    for (const h of headers) {
      if (usedHeaders.has(h)) continue;
      const norm = normalizeHeader(h);
      if (synonyms.includes(norm)) {
        mapping[field] = h;
        usedHeaders.add(h);
        break;
      }
    }
  }

  // Pass 2: Partial substring fallback for remaining unmapped fields
  for (const field of CANONICAL_FIELDS) {
    if (mapping[field]) continue;
    const synonyms = SYNONYM_MAP[field];
    for (const h of headers) {
      if (usedHeaders.has(h)) continue;
      const norm = normalizeHeader(h);
      if (synonyms.some((syn) => norm.includes(syn) || syn.includes(norm))) {
        mapping[field] = h;
        usedHeaders.add(h);
        break;
      }
    }
  }

  return mapping;
}

export function detectColumnsFromRows(rows: Array<Record<string, unknown>>): DetectedColumn[] {
  const headers = Object.keys(rows[0] || {});
  return headers.map((header) => {
    const colValues = rows.map((r) => r[header]);
    const missingCount = colValues.filter(
      (v) => v === null || v === undefined || String(v).trim() === '',
    ).length;
    const sampleValues = colValues
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .slice(0, 3)
      .map((v) => String(v).slice(0, 48));

    return {
      name: header,
      inferredType: inferColumnType(colValues),
      sampleValues,
      missingCount,
    };
  });
}

export function inspectDataset(
  buffer: Buffer,
  fileName: string,
): DatasetInspectionResult {
  const { rows, fileFormat } = parseUploadedBuffer(buffer, fileName);
  if (rows.length === 0) {
    throw new Error('Uploaded dataset contains zero data rows.');
  }

  const headers = Object.keys(rows[0] || {});
  if (headers.length === 0) {
    throw new Error('Uploaded dataset contains no recognizable column headers.');
  }

  const detectedColumns = detectColumnsFromRows(rows);
  const suggestedMapping = suggestColumnMapping(headers);
  return {
    fileFormat,
    rowCount: rows.length,
    detectedColumns,
    suggestedMapping,
    rawRows: rows,
  };
}

function mapFeaturesToAnalyticalModules(features: string[]): string[] {
  const labels: Record<string, string> = {
    historical_sales_analysis: 'Dashboard & Historical Sales Analytics',
    demand_forecasting: 'ML Demand Forecasting',
    revenue_forecasting: 'Revenue Trend Forecasting',
    price_elasticity_estimation: 'Price Elasticity Estimation',
    dynamic_pricing: 'Dynamic Pricing Optimization',
    customer_segmentation: 'Customer Intelligence (RFM + K-Means++)',
    profitability_analysis: 'Profitability & Margin Analytics',
    inventory_forecasting: 'Inventory & Reorder Planning',
  };
  return features.map((f) => labels[f] || f.replace(/_/g, ' '));
}

export function validateAndAdaptDataset(
  rows: Array<Record<string, unknown>>,
  mapping: Record<string, string | null>,
  preDetectedColumns?: Array<{ name: string; inferredType: string; missingCount: number }> | null,
): ValidationAndAdaptationResult {
  const preprocessingLog: string[] = [];
  const issues: string[] = [];

  if (rows.length === 0) {
    return {
      compatibilityStatus: 'incompatible',
      supportedFeatures: [],
      limitations: ['Dataset contains no rows.'],
      qualityReport: {
        originalRecordCount: 0,
        validRecordCount: 0,
        invalidRecordCount: 0,
        duplicateCount: 0,
        missingValueCount: 0,
        detectedColumnTypes: [],
        mappedColumns: {},
        unmappedColumns: [],
        compatibilityStatus: 'incompatible',
        availableAnalyticalModules: [],
        missingInformation: ['Dataset contains zero records.'],
        totalRows: 0,
        validRows: 0,
        missingValuesByColumn: {},
        duplicateRowsCount: 0,
        invalidPriceCount: 0,
        zeroOrInvalidQtyCount: 0,
        returnRowsCount: 0,
        invalidDateCount: 0,
        missingProductCount: 0,
        dateRange: { min: null, max: null },
        uniqueProducts: 0,
        uniqueCustomers: 0,
        priceVariationCV: 0,
        issues: ['Dataset is empty.'],
      },
      preprocessingLog: ['Aborted: dataset contains 0 rows.'],
      normalizedRows: [],
    };
  }

  const allHeaders = Object.keys(rows[0] || {});
  const detectedCols = preDetectedColumns ?? detectColumnsFromRows(rows);
  const detectedColumnTypes = detectedCols.map((c) => ({
    name: c.name,
    inferredType: c.inferredType,
    missingCount: c.missingCount,
  }));

  const mappedColumns: Record<string, string> = {};
  const mappedHeaderSet = new Set<string>();
  for (const [canonical, col] of Object.entries(mapping)) {
    if (col && allHeaders.includes(col)) {
      mappedColumns[canonical] = col;
      mappedHeaderSet.add(col);
    }
  }
  const unmappedColumns = allHeaders.filter((h) => !mappedHeaderSet.has(h));

  const missingValuesByColumn: Record<string, number> = {};
  let missingValueCount = 0;
  for (const col of detectedCols) {
    missingValuesByColumn[col.name] = col.missingCount;
    missingValueCount += col.missingCount;
  }

  const priceCol = mappedColumns.unit_price || null;
  const qtyCol = mappedColumns.quantity || null;
  const revCol = mappedColumns.total_revenue || null;
  const dateCol = mappedColumns.transaction_date || null;
  const prodIdCol = mappedColumns.product_id || null;
  const prodNameCol = mappedColumns.product_name || null;
  const catCol = mappedColumns.category || null;

  const hasProductEntity = Boolean(prodIdCol || prodNameCol || catCol);
  const hasPriceQtyMode = Boolean(priceCol && qtyCol);
  const hasRevenueQtyMode = Boolean(!priceCol && revCol && qtyCol);
  const hasRevenueOnlyMode = Boolean(!priceCol && !qtyCol && revCol);
  const hasFinancialSignal = hasPriceQtyMode || hasRevenueQtyMode || hasRevenueOnlyMode;

  if (!hasProductEntity || !dateCol || !hasFinancialSignal) {
    const missingReq: string[] = [];
    if (!hasProductEntity) missingReq.push('product identifier, product name, or category');
    if (!priceCol && !revCol) missingReq.push('selling price or revenue/purchase amount');
    if (!qtyCol && !revCol) missingReq.push('quantity');
    if (!dateCol) missingReq.push('transaction date');

    issues.push(`Missing required mapped columns: ${missingReq.join(', ')}.`);
    const missingInfo = [
      `Cannot ingest dataset without mapped fields for: ${missingReq.join(', ')}.`,
    ];
    return {
      compatibilityStatus: 'incompatible',
      supportedFeatures: [],
      limitations: missingInfo,
      qualityReport: {
        originalRecordCount: rows.length,
        validRecordCount: 0,
        invalidRecordCount: rows.length,
        duplicateCount: 0,
        missingValueCount,
        detectedColumnTypes,
        mappedColumns,
        unmappedColumns,
        compatibilityStatus: 'incompatible',
        availableAnalyticalModules: [],
        missingInformation: missingInfo,
        totalRows: rows.length,
        validRows: 0,
        missingValuesByColumn,
        duplicateRowsCount: 0,
        invalidPriceCount: 0,
        zeroOrInvalidQtyCount: 0,
        returnRowsCount: 0,
        invalidDateCount: 0,
        missingProductCount: 0,
        dateRange: { min: null, max: null },
        uniqueProducts: 0,
        uniqueCustomers: 0,
        priceVariationCV: 0,
        issues,
      },
      preprocessingLog: [`Schema validation failed: missing ${missingReq.join(', ')}.`],
      normalizedRows: [],
    };
  }

  if (!prodIdCol && !prodNameCol && catCol) {
    preprocessingLog.push(
      `No SKU or product name mapped; using category column "${catCol}" to group transactions cleanly.`,
    );
  }
  if (hasRevenueQtyMode) {
    preprocessingLog.push(
      `Derived per-unit price as (${revCol} / |${qtyCol}|) because unit_price was not supplied separately.`,
    );
  }
  if (hasRevenueOnlyMode) {
    preprocessingLog.push(
      `Revenue-only schema detected ("${revCol}" mapped without quantity or unit_price); unit-level pricing optimization and stock forecasting are disabled.`,
    );
  }

  const seenRowSignatures = new Set<string>();
  let duplicateRowsCount = 0;
  let invalidPriceCount = 0;
  let zeroOrInvalidQtyCount = 0;
  let returnRowsCount = 0;
  let invalidDateCount = 0;
  let missingProductCount = 0;

  const normalizedRows: NormalizedTransactionRow[] = [];
  const uniqueProductSet = new Set<string>();
  const uniqueCustomerSet = new Set<string>();
  const validPrices: number[] = [];
  let minDate: Date | null = null;
  let maxDate: Date | null = null;

  for (const raw of rows) {
    const skuRaw = prodIdCol ? String(raw[prodIdCol] ?? '').trim() : '';
    const nameRaw = prodNameCol ? String(raw[prodNameCol] ?? '').trim() : '';
    const catRaw = catCol ? String(raw[catCol] ?? '').trim() : '';

    const fallbackName = nameRaw || skuRaw || catRaw;
    const sku =
      skuRaw ||
      (nameRaw
        ? nameRaw.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 32)
        : catRaw
          ? `CAT_${catRaw.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 28)}`
          : '');
    const prodName = fallbackName;

    if (!sku && !prodName) {
      missingProductCount++;
      continue;
    }

    const txDate = parseFlexibleDate(raw[dateCol]);
    if (!txDate) {
      invalidDateCount++;
      continue;
    }

    let unitPrice = 0;
    let qty = 1;
    let totalRevenue = 0;

    if (hasPriceQtyMode && priceCol && qtyCol) {
      const p = parseNumeric(raw[priceCol]);
      if (p === null || p <= 0) {
        invalidPriceCount++;
        continue;
      }
      const q = parseNumeric(raw[qtyCol]);
      if (q === null || q === 0) {
        zeroOrInvalidQtyCount++;
        continue;
      }
      unitPrice = p;
      qty = Math.round(q);
      if (qty === 0) {
        zeroOrInvalidQtyCount++;
        continue;
      }
      totalRevenue = Number((unitPrice * qty).toFixed(2));
    } else if (hasRevenueQtyMode && revCol && qtyCol) {
      const q = parseNumeric(raw[qtyCol]);
      if (q === null || q === 0) {
        zeroOrInvalidQtyCount++;
        continue;
      }
      const rev = parseNumeric(raw[revCol]);
      if (rev === null || (q > 0 && rev <= 0)) {
        invalidPriceCount++;
        continue;
      }
      qty = Math.round(q);
      if (qty === 0) {
        zeroOrInvalidQtyCount++;
        continue;
      }
      unitPrice = Number((Math.abs(rev) / Math.abs(qty)).toFixed(4));
      totalRevenue = Number(rev.toFixed(2));
    } else if (hasRevenueOnlyMode && revCol) {
      const rev = parseNumeric(raw[revCol]);
      if (rev === null || rev === 0) {
        invalidPriceCount++;
        continue;
      }
      if (rev < 0) {
        qty = -1;
        unitPrice = Number(Math.abs(rev).toFixed(2));
        totalRevenue = Number(rev.toFixed(2));
      } else {
        qty = 1;
        unitPrice = Number(rev.toFixed(2));
        totalRevenue = Number(rev.toFixed(2));
      }
    }

    const invoiceNo = mappedColumns.invoice_no
      ? String(raw[mappedColumns.invoice_no] ?? '').trim() || null
      : null;
    const isReturn = qty < 0 || (invoiceNo ? invoiceNo.toUpperCase().startsWith('C') : false);
    if (isReturn) returnRowsCount++;

    const customerId = mappedColumns.customer_id
      ? String(raw[mappedColumns.customer_id] ?? '').trim() || null
      : null;

    const sig = `${invoiceNo || ''}|${customerId || ''}|${sku}|${txDate.toISOString()}|${unitPrice}|${qty}|${totalRevenue}`;
    if (seenRowSignatures.has(sig)) {
      duplicateRowsCount++;
      continue;
    }
    seenRowSignatures.add(sig);

    const category = catRaw || 'General';
    const country = mappedColumns.country
      ? String(raw[mappedColumns.country] ?? '').trim() || null
      : null;
    const unitCost = mappedColumns.cost ? parseNumeric(raw[mappedColumns.cost]) : null;
    const inventoryRaw = mappedColumns.inventory ? parseNumeric(raw[mappedColumns.inventory]) : null;
    const leadTimeRaw = mappedColumns.lead_time ? parseNumeric(raw[mappedColumns.lead_time]) : null;
    const promoRaw = mappedColumns.promotion ? raw[mappedColumns.promotion] : null;
    const channel = mappedColumns.channel
      ? String(raw[mappedColumns.channel] ?? '').trim() || 'Direct'
      : 'Direct';

    let discountPct = 0;
    let isPromotion = false;
    if (promoRaw !== null && promoRaw !== undefined && String(promoRaw).trim() !== '') {
      const promoNum = parseNumeric(promoRaw);
      if (promoNum !== null) {
        discountPct = promoNum > 0 && promoNum <= 1 ? promoNum * 100 : Math.max(0, Math.min(90, promoNum));
        isPromotion = discountPct > 0;
      } else {
        const ps = String(promoRaw).trim().toLowerCase();
        isPromotion = ['true', 'yes', '1', 'promo', 'sale'].includes(ps);
      }
    }

    uniqueProductSet.add(sku);
    if (customerId) uniqueCustomerSet.add(customerId);
    if (!isReturn && !hasRevenueOnlyMode) validPrices.push(unitPrice);

    if (!minDate || txDate < minDate) minDate = txDate;
    if (!maxDate || txDate > maxDate) maxDate = txDate;

    normalizedRows.push({
      productSku: sku,
      productName: prodName,
      category,
      transactionDate: txDate,
      unitPrice,
      quantity: qty,
      isReturn,
      totalRevenue,
      customerId,
      invoiceNo,
      country,
      unitCost: unitCost !== null && unitCost >= 0 ? unitCost : null,
      inventoryLevel: inventoryRaw !== null && inventoryRaw >= 0 ? Math.round(inventoryRaw) : null,
      leadTimeDays: leadTimeRaw !== null && leadTimeRaw > 0 ? Math.round(leadTimeRaw) : null,
      isPromotion,
      discountPct,
      channel,
    });
  }

  const invalidRecordCount =
    missingProductCount + invalidPriceCount + zeroOrInvalidQtyCount + invalidDateCount;

  if (missingProductCount > 0) {
    issues.push(`${missingProductCount} rows removed due to missing product identifier/category.`);
    preprocessingLog.push(`Filtered ${missingProductCount} rows with missing product/category.`);
  }
  if (invalidPriceCount > 0) {
    issues.push(`${invalidPriceCount} rows removed due to missing, zero, or negative price/amount.`);
    preprocessingLog.push(`Filtered ${invalidPriceCount} rows with non-positive/invalid price or revenue.`);
  }
  if (zeroOrInvalidQtyCount > 0) {
    issues.push(`${zeroOrInvalidQtyCount} rows removed due to zero or invalid quantity.`);
    preprocessingLog.push(`Filtered ${zeroOrInvalidQtyCount} rows with zero/NaN quantity.`);
  }
  if (invalidDateCount > 0) {
    issues.push(`${invalidDateCount} rows removed due to unparseable transaction dates.`);
    preprocessingLog.push(`Filtered ${invalidDateCount} rows with invalid date format.`);
  }
  if (duplicateRowsCount > 0) {
    issues.push(`${duplicateRowsCount} duplicate transaction rows deduplicated.`);
    preprocessingLog.push(`Deduplicated ${duplicateRowsCount} exact transaction signatures.`);
  }
  if (returnRowsCount > 0) {
    preprocessingLog.push(`Flagged ${returnRowsCount} return/credit-note rows (negative quantity/amount or C-prefixed invoice).`);
  }

  let priceVariationCV = 0;
  if (validPrices.length > 1) {
    const meanP = validPrices.reduce((a, b) => a + b, 0) / validPrices.length;
    const variance =
      validPrices.reduce((acc, p) => acc + Math.pow(p - meanP, 2), 0) / validPrices.length;
    priceVariationCV = meanP > 0 ? Math.sqrt(variance) / meanP : 0;
  }

  const supportedFeatures: string[] = [];
  const limitations: string[] = [];
  const missingInformation: string[] = [];

  if (normalizedRows.length > 0) {
    supportedFeatures.push('historical_sales_analysis');
  }
  const uniqueDays = new Set(normalizedRows.map((r) => r.transactionDate.toISOString().slice(0, 10))).size;

  if (hasRevenueOnlyMode) {
    if (uniqueDays >= 14 && normalizedRows.length >= 20) {
      supportedFeatures.push('revenue_forecasting');
    } else {
      const msg = `Time-series forecasting requires >= 14 distinct days and >= 20 valid rows (found ${uniqueDays} days, ${normalizedRows.length} rows).`;
      limitations.push(msg);
      missingInformation.push(msg);
    }
    const unitMsg =
      'Unit price and unit quantity columns are missing; unit-level demand forecasting, price elasticity, and dynamic pricing are disabled.';
    limitations.push(unitMsg);
    missingInformation.push(unitMsg);
  } else {
    if (uniqueDays >= 14 && normalizedRows.length >= 20) {
      supportedFeatures.push('demand_forecasting');
    } else {
      const msg = `Demand forecasting requires >= 14 distinct days and >= 20 valid transactions (found ${uniqueDays} days, ${normalizedRows.length} rows).`;
      limitations.push(msg);
      missingInformation.push(msg);
    }

    if (priceVariationCV >= 0.02 && normalizedRows.length >= 15) {
      supportedFeatures.push('price_elasticity_estimation');
      supportedFeatures.push('dynamic_pricing');
    } else {
      const msg = 'Historical price variation is minimal or sample size is small; price elasticity and dynamic pricing optimization require >= 2% price variation across >= 15 sales.';
      limitations.push(msg);
      missingInformation.push(msg);
    }
  }

  if (uniqueCustomerSet.size >= 5) {
    supportedFeatures.push('customer_segmentation');
  } else {
    const msg = 'Customer segmentation unavailable: requires Customer ID column with >= 5 unique customers.';
    limitations.push(msg);
    missingInformation.push(msg);
  }

  const hasCosts = normalizedRows.some((r) => r.unitCost !== null);
  if (hasCosts) {
    supportedFeatures.push('profitability_analysis');
  } else {
    const msg = 'Unit procurement costs are missing. Add costs in Products to unlock Gross, Contribution, and Net Profit analytics.';
    limitations.push(msg);
    missingInformation.push(msg);
  }

  const hasInventory = normalizedRows.some((r) => r.inventoryLevel !== null);
  if (hasInventory) {
    supportedFeatures.push('inventory_forecasting');
  } else {
    const msg = 'Inventory stock levels are missing. Add stock levels in Products or Inventory to enable reorder calculations.';
    limitations.push(msg);
    missingInformation.push(msg);
  }

  if (!mappedColumns.promotion) {
    missingInformation.push('Promotion/discount indicator column not mapped.');
  }

  let compatibilityStatus: CompatibilityStatus = 'partially_compatible';
  if (normalizedRows.length < 5) {
    compatibilityStatus = 'insufficient_data';
  } else if (
    supportedFeatures.includes('demand_forecasting') &&
    supportedFeatures.includes('customer_segmentation') &&
    supportedFeatures.includes('profitability_analysis') &&
    supportedFeatures.includes('inventory_forecasting')
  ) {
    compatibilityStatus = 'fully_compatible';
  }

  const availableAnalyticalModules = mapFeaturesToAnalyticalModules(supportedFeatures);

  preprocessingLog.push(
    `Retained ${normalizedRows.length} valid normalized rows across ${uniqueProductSet.size} products/categories and ${uniqueDays} distinct days.`,
  );

  return {
    compatibilityStatus,
    supportedFeatures,
    limitations,
    qualityReport: {
      originalRecordCount: rows.length,
      validRecordCount: normalizedRows.length,
      invalidRecordCount,
      duplicateCount: duplicateRowsCount,
      missingValueCount,
      detectedColumnTypes,
      mappedColumns,
      unmappedColumns,
      compatibilityStatus,
      availableAnalyticalModules,
      missingInformation,
      totalRows: rows.length,
      validRows: normalizedRows.length,
      missingValuesByColumn,
      duplicateRowsCount,
      invalidPriceCount,
      zeroOrInvalidQtyCount,
      returnRowsCount,
      invalidDateCount,
      missingProductCount,
      dateRange: {
        min: minDate ? minDate.toISOString().slice(0, 10) : null,
        max: maxDate ? maxDate.toISOString().slice(0, 10) : null,
      },
      uniqueProducts: uniqueProductSet.size,
      uniqueCustomers: uniqueCustomerSet.size,
      priceVariationCV: Number(priceVariationCV.toFixed(4)),
      issues,
    },
    preprocessingLog,
    normalizedRows,
  };
}
