import { describe, expect, it } from 'vitest';
import { SWC_ALLOCATIONS, SWC_SUPPLY, validateProjectSettings } from '../server/sen/project.js';
describe('SWC public commitments and settings', () => {
  it('allocates the 500,000 supply using the owner percentages', () => {
    expect(SWC_SUPPLY).toBe(500000);
    expect(SWC_ALLOCATIONS.map((item) => item.percent)).toEqual([3, 10, 7, 15, 55, 10]);
    expect(SWC_ALLOCATIONS.reduce((sum, item) => sum + SWC_SUPPLY * item.percent / 100, 0)).toBe(500000);
    expect(SWC_SUPPLY * 55 / 100).toBe(275000);
  });
  it('allows an unpublished contract and listing date', () => {
    expect(validateProjectSettings({})).toEqual({ swcContract: '', swcListingDate: '' });
  });
  it('validates BEP20 contract announcements', () => {
    const address = '0x' + '1'.repeat(40);
    expect(validateProjectSettings({ swcContract: address }).swcContract).toBe(address);
    expect(() => validateProjectSettings({ swcContract: '<script>' })).toThrow('hợp đồng');
    expect(() => validateProjectSettings({ swcContract: '0x' + '0'.repeat(40) })).toThrow('hợp đồng');
  });
  it('rejects invalid dates and listing before the public sale ends', () => {
    expect(() => validateProjectSettings({ swcListingDate: '2027-02-30' })).toThrow('không hợp lệ');
    expect(() => validateProjectSettings({ swcListingDate: '2027-02-25' })).toThrow('Public Sale');
    expect(validateProjectSettings({ swcListingDate: '2027-03-01' }).swcListingDate).toBe('2027-03-01');
  });
});
