/* Public SWC commitments; a contract announcement never enables transfers. */
export const SWC_SUPPLY = 500000;
export const SWC_ALLOCATIONS = [
  { name: 'Đội ngũ', percent: 3 },
  { name: 'Quỹ thưởng và SuperNode', percent: 10 },
  { name: 'Marketing', percent: 7 },
  { name: 'Thanh khoản và niêm yết', percent: 15 },
  { name: 'Người nắm giữ shares', percent: 55 },
  { name: 'Public Sale', percent: 10 },
];
export function validateProjectSettings(values) {
  const contract = String(values.swcContract || '').trim();
  const listingDate = String(values.swcListingDate || '').trim();
  if (contract && (!/^0x[a-fA-F0-9]{40}$/.test(contract) || /^0x0{40}$/i.test(contract))) throw new Error('Địa chỉ hợp đồng BEP20 không hợp lệ.');
  if (listingDate && (!/^\d{4}-\d{2}-\d{2}$/.test(listingDate) || !Number.isFinite(Date.parse(listingDate + 'T00:00:00Z')) || new Date(listingDate + 'T00:00:00Z').toISOString().slice(0, 10) !== listingDate)) throw new Error('Ngày niêm yết không hợp lệ.');
  if (listingDate && listingDate <= '2027-02-25') throw new Error('Ngày niêm yết phải sau đợt Public Sale ngày 25/02/2027.');
  return { swcContract: contract, swcListingDate: listingDate };
}
