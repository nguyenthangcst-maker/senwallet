/* Public SWC commitments; a contract announcement never enables transfers. */
export const SWC_SUPPLY = 500000;
export const SWC_ALLOCATIONS = [
  { name: 'Team', percent: 3 },
  { name: 'Rewards and SuperNode fund', percent: 10 },
  { name: 'Marketing', percent: 7 },
  { name: 'Liquidity and listing', percent: 15 },
  { name: 'Share holders', percent: 55 },
  { name: 'Public Sale', percent: 10 },
];
export function validateProjectSettings(values) {
  const contract = String(values.swcContract || '').trim();
  const listingDate = String(values.swcListingDate || '').trim();
  if (contract && (!/^0x[a-fA-F0-9]{40}$/.test(contract) || /^0x0{40}$/i.test(contract))) throw new Error('Invalid BEP20 contract address.');
  if (listingDate && (!/^\d{4}-\d{2}-\d{2}$/.test(listingDate) || !Number.isFinite(Date.parse(listingDate + 'T00:00:00Z')) || new Date(listingDate + 'T00:00:00Z').toISOString().slice(0, 10) !== listingDate)) throw new Error('Invalid listing date.');
  if (listingDate && listingDate <= '2027-02-25') throw new Error('The listing date must be after the Public Sale ending on 25 February 2027.');
  return { swcContract: contract, swcListingDate: listingDate };
}
