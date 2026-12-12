// Sales > Reports > Sales by product (the page itself lives in salesBreakdown.js).
import { mountSalesBreakdown, numberColumns } from './salesBreakdown.js';

export const mountSalesByProduct = (container) => mountSalesBreakdown(container, {
  id: 'sales-by-product', exportName: 'sales_by_product', exportTitle: 'Sales by product',
  topTitle: 'Top 5 items',
  stats: ['Total product gross sale', 'Total product net sale', 'Total product cost', 'Total product profit'],
  tones: ['slate', 'orange', 'pink', 'slate'],
  columns: [
    { key: 'name', label: 'Product name', text: (r) => r.name },
    { key: 'code', label: 'Product code', text: (r) => r.code },
    { key: 'category', label: 'Product category', text: (r) => r.category },
    { key: 'sub', label: 'Sub category', text: () => '' },
    ...numberColumns('Qty', 'Product'),
  ],
  group: (l) => ({
    key: l.product_id || l.product_name,
    init: { name: l.product_name, code: l.products?.sku || l.products?.barcode || '-', category: l.products?.categories?.name || '-' },
  }),
});
