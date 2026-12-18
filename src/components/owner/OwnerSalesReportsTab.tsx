import React, { useMemo, useState } from 'react';
import {
  Download,
  IndianRupee,
  TrendingUp,
} from 'lucide-react';
import { Product } from '../../data/products';
import { StoreInfo } from '../../data/stores';
import { KiranaOrder, ShopProductCostRecord } from '../../types';
import {
  computeBestSellingProducts,
  computeSalesPerformanceSeries,
  computeSalesPeriodSummary,
  SalesGranularity,
} from '../../utils/shopAnalytics';
import { SalesPerformanceChart } from './OwnerCharts';
import { ProductImage } from '../ProductImage';

interface OwnerSalesReportsTabProps {
  ownedStore: StoreInfo;
  shopOrders: KiranaOrder[];
  shopCosts: Record<string, ShopProductCostRecord>;
  catalogMap: Record<string, Product>;
  onOpenInventoryForCosts: () => void;
}

export const OwnerSalesReportsTab: React.FC<OwnerSalesReportsTabProps> = ({
  ownedStore,
  shopOrders,
  shopCosts,
  catalogMap,
  onOpenInventoryForCosts,
}) => {
  const [granularity, setGranularity] = useState<SalesGranularity>('daily');
  const [bestSellerWindow, setBestSellerWindow] = useState<
    'today' | '7d' | '30d' | 'all'
  >('30d');

  const dailySummary = useMemo(
    () => computeSalesPeriodSummary(shopOrders, shopCosts, 'today'),
    [shopOrders, shopCosts]
  );
  const weeklySummary = useMemo(
    () => computeSalesPeriodSummary(shopOrders, shopCosts, '7d'),
    [shopOrders, shopCosts]
  );
  const monthlySummary = useMemo(
    () => computeSalesPeriodSummary(shopOrders, shopCosts, '30d'),
    [shopOrders, shopCosts]
  );
  const allTimeSummary = useMemo(
    () => computeSalesPeriodSummary(shopOrders, shopCosts, 'all'),
    [shopOrders, shopCosts]
  );

  const chartSeries = useMemo(
    () => computeSalesPerformanceSeries(shopOrders, shopCosts, granularity),
    [shopOrders, shopCosts, granularity]
  );

  const bestSelling = useMemo(
    () => computeBestSellingProducts(shopOrders, bestSellerWindow, catalogMap),
    [shopOrders, bestSellerWindow, catalogMap]
  );

  const totalBestSellingRevenue = useMemo(
    () => bestSelling.reduce((sum, item) => sum + item.salesValue, 0),
    [bestSelling]
  );

  const [csvExportNote, setCsvExportNote] = useState<string | null>(null);

  const escapeCsvCell = (value: string | number, isText = true): string => {
    const raw = String(value ?? '');
    const safe =
      isText && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    if (/[",\n\r]/.test(safe)) {
      return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
  };

  const formatLocalDateParts = (ms: number) => {
    const d = new Date(ms);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hours24 = d.getHours();
    const mins = String(d.getMinutes()).padStart(2, '0');
    const period = hours24 >= 12 ? 'PM' : 'AM';
    const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
    return {
      date: `${yyyy}-${mm}-${dd}`,
      time12: `${hours12}:${mins} ${period}`,
    };
  };

  const handleExportCsv = () => {
    const completed = [...shopOrders]
      .filter((o) => o.status === 'Completed' || o.status === 'Delivered')
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    if (completed.length === 0) return;

    const headers = [
      'Order Number',
      'Date',
      'Time (12h)',
      'Customer Name',
      'Customer Phone',
      'Fulfilment Mode',
      'Order Status',
      'Payment Method',
      'Payment Status',
      'UPI Ref (UTR)',
      'Items Count',
      'Items Purchased',
      'Subtotal (INR)',
      'Discount (INR)',
      'Net Sales (INR)',
      'Delivery Fee (INR)',
      'Grand Total (INR)',
      'Est. Cost of Goods (INR)',
      'Est. Profit (INR)',
    ];

    let totalItemsCount = 0;
    let totalSubtotal = 0;
    let totalDiscount = 0;
    let totalNetSales = 0;
    let totalDeliveryFee = 0;
    let totalGrandTotal = 0;
    let totalCostKnown = 0;
    let totalProfitKnown = 0;
    let allCostsPresent = true;

    const rows = completed.map((o) => {
      const { date, time12 } = formatLocalDateParts(o.createdAtMs);
      const netSales = Math.max(0, o.subtotal - o.discount);
      const discountRatio =
        o.subtotal > 0 ? Math.min(1, o.discount / o.subtotal) : 0;

      let orderCost = 0;
      let orderProfit = 0;
      let orderHasAllCosts = o.items.length > 0;

      const itemsSummary = o.items
        .map((item) => {
          const unitLbl =
            item.quantityLabel ||
            `${item.quantity} ${item.baseUnit || item.unitEn}`;
          return `${item.nameEn} (${unitLbl}) - Rs.${Math.round(item.lineTotal * 100) / 100}`;
        })
        .join(' | ');

      for (const item of o.items) {
        const costRec = shopCosts[item.productId];
        if (
          !costRec ||
          typeof costRec.costPrice !== 'number' ||
          costRec.costPrice <= 0
        ) {
          orderHasAllCosts = false;
        } else {
          const priceBasis = Math.max(1, Number(item.priceUnitBaseQty ?? 1));
          const billedUnits = item.quantity / priceBasis;
          const effectiveSell = item.unitPrice * (1 - discountRatio);
          orderCost += costRec.costPrice * billedUnits;
          orderProfit += (effectiveSell - costRec.costPrice) * billedUnits;
        }
      }

      if (!orderHasAllCosts) {
        allCostsPresent = false;
      } else {
        totalCostKnown += orderCost;
        totalProfitKnown += orderProfit;
      }

      totalItemsCount += o.items.length;
      totalSubtotal += o.subtotal;
      totalDiscount += o.discount;
      totalNetSales += netSales;
      totalDeliveryFee += o.deliveryFee;
      totalGrandTotal += o.grandTotal;

      const fulfilmentLabel =
        o.fulfilmentMode === 'shop-delivery' ? 'Shop Delivery' : 'Self Pickup';

      return [
        escapeCsvCell(o.orderNumber),
        escapeCsvCell(date),
        escapeCsvCell(time12),
        escapeCsvCell(o.customerName),
        escapeCsvCell(o.customerPhone),
        escapeCsvCell(fulfilmentLabel),
        escapeCsvCell(o.status),
        escapeCsvCell(o.paymentMethod),
        escapeCsvCell(o.paymentStatus),
        escapeCsvCell(o.utrNumber ?? o.transactionId ?? ''),
        escapeCsvCell(o.items.length, false),
        escapeCsvCell(itemsSummary),
        escapeCsvCell(Math.round(o.subtotal * 100) / 100, false),
        escapeCsvCell(Math.round(o.discount * 100) / 100, false),
        escapeCsvCell(Math.round(netSales * 100) / 100, false),
        escapeCsvCell(Math.round(o.deliveryFee * 100) / 100, false),
        escapeCsvCell(Math.round(o.grandTotal * 100) / 100, false),
        escapeCsvCell(
          orderHasAllCosts ? Math.round(orderCost * 100) / 100 : 'Not Set',
          !orderHasAllCosts
        ),
        escapeCsvCell(
          orderHasAllCosts ? Math.round(orderProfit * 100) / 100 : 'Not Set',
          !orderHasAllCosts
        ),
      ];
    });

    const totalsRow = [
      escapeCsvCell('TOTAL'),
      escapeCsvCell(`${completed.length} Completed Orders`),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(totalItemsCount, false),
      escapeCsvCell(''),
      escapeCsvCell(Math.round(totalSubtotal * 100) / 100, false),
      escapeCsvCell(Math.round(totalDiscount * 100) / 100, false),
      escapeCsvCell(Math.round(totalNetSales * 100) / 100, false),
      escapeCsvCell(Math.round(totalDeliveryFee * 100) / 100, false),
      escapeCsvCell(Math.round(totalGrandTotal * 100) / 100, false),
      escapeCsvCell(
        allCostsPresent ? Math.round(totalCostKnown * 100) / 100 : 'Partial/Not Set',
        !allCostsPresent
      ),
      escapeCsvCell(
        allCostsPresent ? Math.round(totalProfitKnown * 100) / 100 : 'Partial/Not Set',
        !allCostsPresent
      ),
    ];

    const csv = [
      headers.map((h) => escapeCsvCell(h)).join(','),
      ...rows.map((r) => r.join(',')),
      totalsRow.join(','),
    ].join('\r\n');

    // UTF-8 BOM ensures Microsoft Excel and LibreOffice decode currency and Unicode cleanly
    const blob = new Blob(['\uFEFF' + csv], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const localToday = formatLocalDateParts(Date.now()).date;
    const filename = `${ownedStore.id}-sales-report-${localToday}.csv`;

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    setCsvExportNote(
      `Exported ${completed.length} completed order${completed.length === 1 ? '' : 's'} to ${filename}`
    );
    setTimeout(() => setCsvExportNote(null), 5000);
  };

  return (
    <div className="space-y-5">
      {/* Header & CSV Export */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-base font-semibold text-[#1F241F]">
            Sales Reports — {ownedStore.nameEn}
          </h3>
          <p className="text-xs text-[#666B64]">
            Actual completed sales revenue, gross profit, and best-selling
            products
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {csvExportNote && (
            <span className="rounded-lg border border-[#C5DEC9] bg-[#F4FAF6] px-2.5 py-1.5 text-[11px] font-medium text-[#1E5C3E]">
              {csvExportNote}
            </span>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={allTimeSummary.completedCount === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#C5DEC9] bg-[#EAF5EE] px-3.5 py-2 text-xs font-semibold text-[#1E5C3E] transition-colors hover:bg-[#dcefe2] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>
              Export CSV ({allTimeSummary.completedCount})
            </span>
          </button>
        </div>
      </div>

      {/* Total Sales + Daily, Weekly, Monthly Revenue Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            title: 'Total Sales (All Time)',
            summary: allTimeSummary,
            highlight: true,
          },
          {
            title: 'Daily Revenue (Today)',
            summary: dailySummary,
            highlight: false,
          },
          {
            title: 'Weekly Revenue (7 Days)',
            summary: weeklySummary,
            highlight: false,
          },
          {
            title: 'Monthly Revenue (30 Days)',
            summary: monthlySummary,
            highlight: false,
          },
        ].map(({ title, summary, highlight }) => (
          <div
            key={title}
            className={`rounded-2xl border p-4 ${
              highlight
                ? 'border-[#236B48] bg-[#236B48] text-white'
                : 'border-[#ECE7DC] bg-white text-[#1F241F]'
            }`}
          >
            <p
              className={`text-xs font-medium ${
                highlight ? 'text-[#D6EFE0]' : 'text-[#5F645E]'
              }`}
            >
              {title}
            </p>
            <p className="font-display mt-1.5 text-2xl font-semibold tabular-nums">
              ₹{summary.revenue.toLocaleString('en-IN')}
            </p>
            <div
              className={`mt-2 space-y-0.5 text-[11px] tabular-nums ${
                highlight ? 'text-[#D6EFE0]' : 'text-[#666B64]'
              }`}
            >
              <p>
                {summary.completedCount} completed order
                {summary.completedCount === 1 ? '' : 's'} · Avg ₹
                {summary.avgOrderValue.toLocaleString('en-IN')}
              </p>
              <p>
                Profit:{' '}
                <strong
                  className={
                    highlight
                      ? 'text-white'
                      : summary.estimatedProfit === null
                        ? 'text-[#A0620A]'
                        : 'text-[#236B48]'
                  }
                >
                  {summary.estimatedProfit === null
                    ? 'Enter cost prices'
                    : `₹${summary.estimatedProfit.toLocaleString('en-IN')}`}
                </strong>
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* Missing Purchase Costs Notice (Transparent Profit Calculation) */}
      {allTimeSummary.missingCostCount > 0 && allTimeSummary.completedCount > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-[#EED9B7] bg-[#FEF9EE] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5 text-xs text-[#7A4A06]">
            <IndianRupee className="mt-0.5 h-4 w-4 shrink-0 text-[#B27412]" />
            <div>
              <p className="font-semibold">
                Purchase cost prices missing for {allTimeSummary.missingCostCount}{' '}
                sold product{allTimeSummary.missingCostCount === 1 ? '' : 's'}
              </p>
              <p className="mt-0.5 text-[#8E5B0C]">
                Add private purchase costs in Inventory Management to compute exact gross profit across all reports.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenInventoryForCosts}
            className="rounded-xl bg-[#236B48] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1B5539] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Enter Cost Prices
          </button>
        </div>
      )}

      {/* Sales Performance Chart */}
      <div className="rounded-2xl border border-[#ECE7DC] bg-white p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-display text-base font-semibold text-[#1F241F]">
              Sales Performance Chart
            </h4>
            <p className="text-xs text-[#666B64]">
              Revenue trend from completed orders — hover or tap bars for exact figures
            </p>
          </div>

          <div className="inline-flex rounded-xl border border-[#E5DFD3] bg-[#F8F5EE] p-0.5 text-xs font-semibold">
            {(
              [
                ['daily', 'Daily (7d)'],
                ['weekly', 'Weekly (4w)'],
                ['monthly', 'Monthly (6m)'],
              ] as const
            ).map(([g, label]) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`rounded-lg px-3 py-1.5 transition-all cursor-pointer whitespace-nowrap ${
                  granularity === g
                    ? 'bg-white text-[#1F241F] shadow-2xs'
                    : 'text-[#646962] hover:text-[#1F241F]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <SalesPerformanceChart buckets={chartSeries} height={255} />
      </div>

      {/* Best-Selling Products Table */}
      <div className="overflow-hidden rounded-2xl border border-[#ECE7DC] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE7DC] bg-[#F8F5EE] px-4 py-3">
          <div>
            <h4 className="font-display text-sm font-semibold text-[#1F241F]">
              Best-Selling Products
            </h4>
            <p className="text-[11px] text-[#666B64]">
              Ranked by actual revenue from completed orders
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-[#E5DFD3] bg-white p-0.5 text-[11px] font-semibold">
            {(
              [
                ['today', 'Today'],
                ['7d', '7 Days'],
                ['30d', '30 Days'],
                ['all', 'All Time'],
              ] as const
            ).map(([w, label]) => (
              <button
                key={w}
                type="button"
                onClick={() => setBestSellerWindow(w)}
                className={`rounded-md px-2.5 py-1 cursor-pointer ${
                  bestSellerWindow === w
                    ? 'bg-[#236B48] text-white'
                    : 'text-[#646962] hover:text-[#1F241F]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {bestSelling.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <TrendingUp className="mx-auto h-7 w-7 text-[#9EA29A]" />
            <p className="mt-2 text-xs font-semibold text-[#1F241F]">
              No completed product sales in this period
            </p>
            <p className="mt-0.5 text-[11px] text-[#646962]">
              Complete customer orders to generate live best-seller rankings.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#ECE7DC] bg-[#FCFBF7] text-[11px] font-semibold text-[#5F645E]">
                <tr>
                  <th className="px-4 py-2.5">Rank</th>
                  <th className="px-3 py-2.5">Product</th>
                  <th className="px-3 py-2.5 text-right">Orders</th>
                  <th className="px-3 py-2.5 text-right">Quantity Sold</th>
                  <th className="px-3 py-2.5 text-right">Revenue ₹</th>
                  <th className="px-4 py-2.5 text-right">Sales Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3EFE6]">
                {bestSelling.map((entry) => {
                  const share =
                    totalBestSellingRevenue > 0
                      ? Math.round(
                          (entry.salesValue / totalBestSellingRevenue) * 1000
                        ) / 10
                      : 0;
                  return (
                    <tr key={entry.productId} className="hover:bg-[#FCFBF7]">
                      <td className="px-4 py-2.5 font-semibold text-[#7A7E77] tabular-nums">
                        #{entry.rank}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#F0EBE1] bg-white p-1">
                            <ProductImage
                              src={entry.image}
                              alt={entry.nameEn}
                              fallbackIconClassName="h-4 w-4 text-[#9EA29A]"
                            />
                          </div>
                          <span className="font-semibold text-[#1F241F]">
                            {entry.nameEn}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[#3C413B]">
                        {entry.orderCount}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-[#3C413B]">
                        {entry.quantitySoldLabel}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-[#236B48] tabular-nums">
                        ₹{entry.salesValue.toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums">
                        <div className="inline-flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#EFECE4]">
                            <div
                              className="h-full rounded-full bg-[#236B48]"
                              style={{ width: `${Math.min(100, Math.max(4, share))}%` }}
                            />
                          </div>
                          <span className="w-10 text-right text-[11px] font-medium text-[#5F645E]">
                            {share}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
