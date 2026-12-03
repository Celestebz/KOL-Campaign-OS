import { cooperationCost } from './cooperationCost';

test('project costs take priority over the video quote, including zero and missing fees', () => {
  const video = { campaign_kol_id: 8, cooperation_type: 'paid_product', cooperation_price: '999 EUR' };
  expect(cooperationCost({ ...video, collaboration_fee: '200.50', collaboration_currency: 'USD' })).toBe('200.50 USD');
  expect(cooperationCost({ ...video, collaboration_fee: 0, collaboration_currency: 'USD' })).toBe('0 USD');
  expect(cooperationCost(video)).toBe('未填写');
  expect(cooperationCost({ ...video, cooperation_type: 'product_exchange' })).toBe('现金 0');
  expect(cooperationCost({ cooperation_price: '999 EUR' })).toBe('999 EUR');
});
