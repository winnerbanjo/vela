import { describe, expect, it } from 'vitest';
import {
  COUNTRIES,
  defaultCurrencyFor,
  isSupportedCountry,
  normalizePhone,
  SUPPORTED_CURRENCIES,
} from '../../src/shared/phone.js';

describe('normalizePhone', () => {
  it('stores Nigerian numbers from any common local spelling as E.164', () => {
    expect(normalizePhone('0801 234 5678', 'NG')).toBe('+2348012345678');
    expect(normalizePhone('0801-234-5678', 'NG')).toBe('+2348012345678');
    expect(normalizePhone('8012345678', 'NG')).toBe('+2348012345678');
    expect(normalizePhone('2348012345678', 'NG')).toBe('+2348012345678');
    expect(normalizePhone('+2348012345678', 'NG')).toBe('+2348012345678');
  });

  it('rejects a number whose dialling code is not the selected country', () => {
    expect(normalizePhone('+2348012345678', 'GH')).toBeNull();
    expect(normalizePhone('+233241234567', 'NG')).toBeNull();
  });

  it('rejects wrong lengths, empty values, and international prefixes', () => {
    expect(normalizePhone('0801234', 'NG')).toBeNull();
    expect(normalizePhone('080123456789', 'NG')).toBeNull();
    expect(normalizePhone('', 'NG')).toBeNull();
    expect(normalizePhone('not a phone', 'NG')).toBeNull();
    expect(normalizePhone('002348012345678', 'NG')).toBeNull();
    expect(normalizePhone('+2348012345678', 'ZZ')).toBeNull();
  });

  it('handles other markets with their own national lengths', () => {
    expect(normalizePhone('024 123 4567', 'GH')).toBe('+233241234567');
    expect(normalizePhone('0712 345 678', 'KE')).toBe('+254712345678');
    expect(normalizePhone('07911 123456', 'GB')).toBe('+447911123456');
    expect(normalizePhone('(415) 555-2671', 'US')).toBe('+14155552671');
    expect(normalizePhone('0151 23456789', 'DE')).toBe('+4915123456789');
  });

  it('accepts only countries in the explicit table', () => {
    expect(isSupportedCountry('ng')).toBe(true);
    expect(isSupportedCountry('ZZ')).toBe(false);
    expect(
      Object.values(COUNTRIES).every((country) => SUPPORTED_CURRENCIES.has(country.currency)),
    ).toBe(true);
  });

  it('exposes a default currency for the store step', () => {
    expect(defaultCurrencyFor('NG')).toBe('NGN');
    expect(defaultCurrencyFor('gb')).toBe('GBP');
    expect(defaultCurrencyFor('ZZ')).toBeNull();
  });
});
