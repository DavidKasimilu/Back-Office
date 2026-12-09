// plural(1, 'item') -> "1 item"   plural(3, 'item') -> "3 items"   plural(2, 'category', 'categories') -> "2 categories"
export const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
