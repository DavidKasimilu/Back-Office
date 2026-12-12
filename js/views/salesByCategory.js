// Sales > Reports > Sales by category (the page itself lives in salesBreakdown.js).
import { mountSalesBreakdown, numberColumns } from './salesBreakdown.js';

export const mountSalesByCategory = (container) => mountSalesBreakdown(container, {
  id: 'sales-by-category', exportName: 'sales_by_category', exportTitle: 'Sales by category',
  topTitle: 'Top 5 categories',
  stats: ['Total category gross sale', 'Total category net sale', 'Total category cost', 'Total category profit'],
  tones: ['slate', 'green', 'pink', 'slate'],
  columns: [
    { key: 'name', label: 'Product category', text: (r) => r.name },
    { key: 'sub', label: 'Sub category', text: () => '' },
    ...numberColumns('Sold qty', 'Category'),
  ],
  group: (l) => ({
    key: l.products?.category_id || 'none',
    init: { name: l.products?.categories?.name || 'Uncategorized' },
  }),
});
