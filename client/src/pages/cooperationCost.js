export function cooperationCost(record = {}) {
  if (!record.campaign_kol_id) return record.cooperation_price || '—';
  if (record.cooperation_type === 'product_exchange') return '现金 0';
  if (record.collaboration_fee == null || record.collaboration_fee === '') return '未填写';
  return `${record.collaboration_fee} ${record.collaboration_currency || ''}`.trim();
}
