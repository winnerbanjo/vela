/**
 * Country dialling rules for the signup wizard.
 *
 * Step 1 accepts a phone number against the country the merchant selected and
 * stores it in E.164 form only. Keeping the table here (rather than a broad
 * libphonenumber dependency) means the supported markets are explicit and the
 * rule is small enough to unit test. A number is valid when its dialling code
 * matches the country and its national part has a supported length.
 */

export interface CountryDialling {
  readonly code: string;
  readonly name: string;
  readonly dialCode: string;
  readonly nationalLengths: readonly number[];
  readonly currency: string;
}

export const COUNTRIES: Readonly<Record<string, CountryDialling>> = {
  NG: { code: 'NG', name: 'Nigeria', dialCode: '234', nationalLengths: [10], currency: 'NGN' },
  GH: { code: 'GH', name: 'Ghana', dialCode: '233', nationalLengths: [9], currency: 'GHS' },
  KE: { code: 'KE', name: 'Kenya', dialCode: '254', nationalLengths: [9], currency: 'KES' },
  ZA: { code: 'ZA', name: 'South Africa', dialCode: '27', nationalLengths: [9], currency: 'ZAR' },
  UG: { code: 'UG', name: 'Uganda', dialCode: '256', nationalLengths: [9], currency: 'UGX' },
  TZ: { code: 'TZ', name: 'Tanzania', dialCode: '255', nationalLengths: [9], currency: 'TZS' },
  RW: { code: 'RW', name: 'Rwanda', dialCode: '250', nationalLengths: [9], currency: 'RWF' },
  ZM: { code: 'ZM', name: 'Zambia', dialCode: '260', nationalLengths: [9], currency: 'ZMW' },
  BW: { code: 'BW', name: 'Botswana', dialCode: '267', nationalLengths: [8], currency: 'BWP' },
  NA: { code: 'NA', name: 'Namibia', dialCode: '264', nationalLengths: [9], currency: 'NAD' },
  SN: { code: 'SN', name: 'Senegal', dialCode: '221', nationalLengths: [9], currency: 'XOF' },
  CI: {
    code: 'CI',
    name: "Côte d'Ivoire",
    dialCode: '225',
    nationalLengths: [10],
    currency: 'XOF',
  },
  CM: { code: 'CM', name: 'Cameroon', dialCode: '237', nationalLengths: [9], currency: 'XAF' },
  US: { code: 'US', name: 'United States', dialCode: '1', nationalLengths: [10], currency: 'USD' },
  CA: { code: 'CA', name: 'Canada', dialCode: '1', nationalLengths: [10], currency: 'CAD' },
  GB: {
    code: 'GB',
    name: 'United Kingdom',
    dialCode: '44',
    nationalLengths: [10],
    currency: 'GBP',
  },
  IE: { code: 'IE', name: 'Ireland', dialCode: '353', nationalLengths: [9], currency: 'EUR' },
  FR: { code: 'FR', name: 'France', dialCode: '33', nationalLengths: [9], currency: 'EUR' },
  DE: { code: 'DE', name: 'Germany', dialCode: '49', nationalLengths: [10, 11], currency: 'EUR' },
  ES: { code: 'ES', name: 'Spain', dialCode: '34', nationalLengths: [9], currency: 'EUR' },
  IT: { code: 'IT', name: 'Italy', dialCode: '39', nationalLengths: [9, 10], currency: 'EUR' },
  NL: { code: 'NL', name: 'Netherlands', dialCode: '31', nationalLengths: [9], currency: 'EUR' },
  PT: { code: 'PT', name: 'Portugal', dialCode: '351', nationalLengths: [9], currency: 'EUR' },
  AE: {
    code: 'AE',
    name: 'United Arab Emirates',
    dialCode: '971',
    nationalLengths: [9],
    currency: 'AED',
  },
  IN: { code: 'IN', name: 'India', dialCode: '91', nationalLengths: [10], currency: 'INR' },
};

export const SUPPORTED_CURRENCIES: ReadonlySet<string> = new Set(
  Object.values(COUNTRIES).map((country) => country.currency),
);

export function isSupportedCountry(code: string): boolean {
  return Object.hasOwn(COUNTRIES, code.toUpperCase());
}

/**
 * Returns E.164 (`+<dial><national>`) or null when the number does not belong
 * to the selected country. Accepts the usual local spellings (leading zero,
 * spaces, dashes, brackets) but never a foreign dialling code.
 */
export function normalizePhone(input: string, countryCode: string): string | null {
  const country = COUNTRIES[countryCode.toUpperCase()];
  if (!country) return null;

  const cleaned = input.trim().replace(/[\s().-]/g, '');
  if (cleaned.length === 0 || !/^\+?\d+$/.test(cleaned)) return null;
  // `00` is an international prefix whose country is not the selected one.
  if (cleaned.startsWith('00')) return null;

  const hasPlus = cleaned.startsWith('+');
  const digits = hasPlus ? cleaned.slice(1) : cleaned;

  let national: string;
  if (hasPlus) {
    if (!digits.startsWith(country.dialCode)) return null;
    national = digits.slice(country.dialCode.length);
  } else if (digits.startsWith('0')) {
    national = digits.replace(/^0+/, '');
  } else if (
    digits.startsWith(country.dialCode) &&
    country.nationalLengths.includes(digits.length - country.dialCode.length)
  ) {
    national = digits.slice(country.dialCode.length);
  } else {
    national = digits;
  }

  if (!country.nationalLengths.includes(national.length)) return null;

  const e164 = `+${country.dialCode}${national}`;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

/** The default currency for a country, used to preselect the store step. */
export function defaultCurrencyFor(countryCode: string): string | null {
  return COUNTRIES[countryCode.toUpperCase()]?.currency ?? null;
}
