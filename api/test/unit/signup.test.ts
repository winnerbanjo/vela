import { describe, expect, it } from 'vitest';
import { signupStep } from '../../src/modules/identity/signup.js';
import { isReservedSlug, isValidSlug, slugify } from '../../src/shared/slug.js';

describe('signupStep', () => {
  it('resumes at the first unfinished step', () => {
    expect(signupStep({ emailVerifiedAt: null, storeSlug: null })).toBe('verify_otp');
    expect(signupStep({ emailVerifiedAt: new Date(), storeSlug: null })).toBe('store');
    expect(signupStep({ emailVerifiedAt: new Date(), storeSlug: 'studio-teni' })).toBe('finalize');
  });
});

describe('store slug rules', () => {
  it('accepts 3-63 lowercase URL-safe names', () => {
    expect(isValidSlug('abc')).toBe(true);
    expect(isValidSlug('studio-teni-2')).toBe(true);
    expect(isValidSlug('a'.repeat(63))).toBe(true);
  });

  it('rejects too-short, too-long, and unsafe names', () => {
    expect(isValidSlug('ab')).toBe(false);
    expect(isValidSlug('a'.repeat(64))).toBe(false);
    expect(isValidSlug('-studio')).toBe(false);
    expect(isValidSlug('studio-')).toBe(false);
    expect(isValidSlug('Studio-Teni')).toBe(false);
    expect(isValidSlug('studio_teni')).toBe(false);
  });

  it('blocks reserved words case-insensitively', () => {
    expect(isReservedSlug('api')).toBe(true);
    expect(isReservedSlug('APP')).toBe(true);
    expect(isReservedSlug('register')).toBe(true);
    expect(isReservedSlug('studio-teni')).toBe(false);
  });

  it('derives a usable slug from a store name', () => {
    expect(slugify('Studio Teni')).toBe('studio-teni');
    expect(slugify('  Teni & Co.  ')).toBe('teni-co');
    const fallback = slugify('!!');
    expect(isValidSlug(fallback)).toBe(true);
    expect(fallback.startsWith('shop-')).toBe(true);
  });
});
