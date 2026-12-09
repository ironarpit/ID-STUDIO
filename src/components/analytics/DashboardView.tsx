import React from 'react';
import { AnalyticsViewType, Product, ComputedProductAnalytics, StockReportMeta, AuditType } from '../../types';
import { RetailDashboardSummary, computeWorkingCapitalSummary } from '../../utils/analytics';
import { KpiSummaryRow } from './KpiSummaryRow';
import { DataSourceBadge } from './DataSourceBadge';
import { TopAlertsSection } from './TopAlertsSection';
import { RetailCharts } from './RetailCharts';
import { WorkingCapitalSection } from './WorkingCapitalSection';
import { ActionableRecommendationsSection } from './ActionableRecommendationsSection';
import { SalesVsInventoryMatrix } from './SalesVsInventoryMatrix';
import { ShareReportMenu } from './ShareReportMenu';
import {
  StockReportPayload,
  formatReportPeriodClean,
  formatReportTimestamp,
  normalizeStoreName,
} from '../../utils/stockReportTypes';

interface DashboardViewProps {
  summary: RetailDashboardSummary;
  onSelectView: (view: AnalyticsViewType) => void;
  products: Product[];
  analyticsMap: Map<string, ComputedProductAnalytics>;
  reportMeta?: StockReportMeta | null;
  storeName?: string;
  onSelectProduct?: (p: Product) => void;
  onInspectProducts?: (products: Product[], title: string) => void;
  onStartFloorAudit?: (title: string, type: AuditType, products: Product[]) => void;
  isDarkMode?: boolean;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  summary,
  onSelectView,
  products,
  analyticsMap,
  reportMeta,
  storeName = 'PATAN',
  onSelectProduct = () => {},
  onInspectProducts = () => {},
  onStartFloorAudit,
  isDarkMode
}) => {
  const buildOverviewSharePayload = (): StockReportPayload => {
    const cap = computeWorkingCapitalSummary(products, analyticsMap);
    const cleanStore = normalizeStoreName(storeName, reportMeta);
    const cleanPeriod = formatReportPeriodClean(undefined, reportMeta);

    const kpiRows = [
      { metric: 'Total SKUs in Stock Memory', count: summary?.totalProducts || products.length, notes: 'Active store catalog' },
      { metric: 'Total Inventory Cost Value', count: `₹${Math.round(summary?.totalInventoryValue || 0).toLocaleString('en-IN')}`, notes: 'Capital invested at cost' },
      { metric: 'Total Sales Revenue', count: `₹${Math.round(summary?.totalSalesValue || 0).toLocaleString('en-IN')}`, notes: 'Sales period throughput' },
      { metric: 'Out of Stock SKUs', count: summary?.outOfStockCount || 0, notes: 'Zero stock units' },
      { metric: 'Low Stock SKUs (< 7d)', count: summary?.lowStockCount || 0, notes: 'Immediate reorder watch' },
      { metric: 'Dead Stock SKUs', count: summary?.deadStockCount || 0, notes: 'Zero sales + stock' },
      { metric: 'Overstock SKUs (> 60d)', count: summary?.overstockCount || 0, notes: 'Excess buffer capital' },
    ];

    const capitalRows = [
      { bucket: 'Total Capital in Stock', value: cap.totalInventoryValue || 0, detail: 'Complete stock cost valuation' },
      { bucket: 'Healthy Active Capital', value: cap.healthyStockValue || 0, detail: 'Optimally turning stock' },
      { bucket: 'Dead Stock Capital', value: cap.deadStockValue || 0, detail: 'Zero sales + active stock' },
      { bucket: 'Slow Moving Capital', value: cap.slowMovingValue || 0, detail: 'Low turnover products' },
      { bucket: 'Overstock Capital', value: cap.overstockValue || 0, detail: '>60 days stock cover' },
    ];

    return {
      reportId: 'stock_iq_executive_overview',
      title: 'Stock IQ Executive Overview',
      storeName: cleanStore,
      salesPeriod: cleanPeriod,
      generatedAt: formatReportTimestamp(),
      summaryKPIs: [
        { label: 'Total SKUs', value: (summary?.totalProducts || products.length).toLocaleString('en-IN') },
        { label: 'Inventory Cost', value: `₹${Math.round(summary?.totalInventoryValue || 0).toLocaleString('en-IN')}` },
        { label: 'Sales Value', value: `₹${Math.round(summary?.totalSalesValue || 0).toLocaleString('en-IN')}` },
        { label: 'OOS / Low Stock', value: `${summary?.outOfStockCount || 0} / ${summary?.lowStockCount || 0}` },
      ],
      totalCount: kpiRows.length + capitalRows.length,
      sections: [
        {
          title: 'Key Store Metrics & Risk Alerts',
          count: kpiRows.length,
          columns: [
            { key: 'metric', label: 'Indicator', type: 'text', align: 'left', weight: 2 },
            { key: 'count', label: 'Value / Count', type: 'text', align: 'right', minWidth: 145 },
            { key: 'notes', label: 'Context', type: 'text', align: 'left', weight: 2 },
          ],
          rows: kpiRows,
        },
        {
          title: 'Working Capital Allocation',
          count: capitalRows.length,
          columns: [
            { key: 'bucket', label: 'Capital Bucket', type: 'text', align: 'left', weight: 2 },
            { key: 'value', label: 'Cost Valuation', type: 'currency', align: 'right', minWidth: 150 },
            { key: 'detail', label: 'Classification', type: 'text', align: 'left', weight: 2 },
          ],
          rows: capitalRows,
        },
      ],
    };
  };

  return (
    <div className="space-y-4 w-full overflow-x-hidden">
      {/* 1. Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-0.5">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            Stock IQ Overview
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Real-time inventory intelligence for smarter decisions.
          </p>
        </div>
        <ShareReportMenu
          getPayload={buildOverviewSharePayload}
          disabled={products.length === 0}
          isDarkMode={isDarkMode}
          compact
        />
      </div>

      {/* 2. KPI Summary Row (Total Products, Inventory Value, Out of Stock, Low Stock) */}
      <KpiSummaryRow
        summary={summary}
        onSelectView={onSelectView}
        isDarkMode={isDarkMode}
      />

      {/* 3. Top Alerts & Risk Monitoring */}
      <TopAlertsSection
        summary={summary}
        products={products}
        analyticsMap={analyticsMap}
        onSelectView={onSelectView}
        isDarkMode={isDarkMode}
        reportMeta={reportMeta}
        storeName={storeName}
      />

      {/* 4. Active Stock / Central Engine Sync Status (Compact Secondary Panel) */}
      <DataSourceBadge
        reportMeta={reportMeta || null}
        totalProducts={summary?.totalProducts || products.length}
        isDarkMode={isDarkMode}
      />

      {/* 5. Analytics at a Glance (3-Column Desktop Chart Grid) */}
      <RetailCharts
        products={products}
        analyticsMap={analyticsMap}
        isDarkMode={isDarkMode}
        onInspectProducts={onInspectProducts}
        onSelectView={onSelectView}
        reportMeta={reportMeta}
        storeName={storeName}
      />

      {/* 6. Working Capital & Stock Money Breakdown */}
      <WorkingCapitalSection
        products={products}
        analyticsMap={analyticsMap}
        onSelectView={onSelectView}
        isDarkMode={isDarkMode}
        reportMeta={reportMeta}
        storeName={storeName}
      />

      {/* 7. Actionable Recommendations */}
      <ActionableRecommendationsSection
        products={products}
        analyticsMap={analyticsMap}
        onSelectView={onSelectView}
        isDarkMode={isDarkMode}
        reportMeta={reportMeta}
        storeName={storeName}
      />

      {/* 8. Sales Performance vs Inventory Value Matrix (2x2) */}
      <SalesVsInventoryMatrix
        products={products}
        analyticsMap={analyticsMap}
        onSelectView={onSelectView}
        onInspectProducts={onInspectProducts}
        isDarkMode={isDarkMode}
        reportMeta={reportMeta}
        storeName={storeName}
      />
    </div>
  );
};
