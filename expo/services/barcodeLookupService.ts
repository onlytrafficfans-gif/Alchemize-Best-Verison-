/**
 * Barcode product lookup via Open Food Facts.
 *
 * Used by the calorie scanner so a scanned barcode fills in the product name and
 * nutrition values instead of forcing the user to type everything by hand. The
 * lookup is best-effort: a missing catalog record returns null and the manual
 * form still works.
 *
 * API v3's product_type=all lookup routes across the Open Facts family, rather
 * than checking only the Open Food Facts food catalog. The server handles
 * barcode normalization, so keep the scanner-provided digits intact.
 */

export interface BarcodeProduct {
  name: string;
  brand: string | null;
  servingSize: string | null;
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
}

const ENDPOINT = 'https://world.openfoodfacts.org/api/v3/product';
const USER_AGENT = 'Alchemize/1.4.11 (https://github.com/internetkartel03/alchemize-rork)';
const FIELDS = [
  'product_name',
  'generic_name',
  'brands',
  'serving_size',
  'nutriments',
].join(',');

function toNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? Math.round(parsed * 10) / 10 : null;
}

function pickServing(nutriments: Record<string, unknown>, key: string): number | null {
  return toNumber(nutriments[`${key}_serving`])
    ?? toNumber(nutriments[`${key}_100g`])
    ?? toNumber(nutriments[key])
    ?? toNumber(nutriments[`${key}_value`]);
}

export async function lookupBarcodeProduct(code: string): Promise<BarcodeProduct | null> {
  const trimmed = code.trim();
  if (!trimmed) return null;

  try {
    const response = await fetch(
      `${ENDPOINT}/${encodeURIComponent(trimmed)}?product_type=all&fields=${FIELDS}`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
      },
    );

    // A 404 means no catalog entry. Log other HTTP failures separately so a
    // service/rate-limit problem is diagnosable instead of looking like a miss.
    if (response.status === 404) return null;
    if (!response.ok) {
      console.warn(`[BarcodeLookup] Catalog request failed (HTTP ${response.status})`);
      return null;
    }

    const payload = await response.json();
    if (payload?.status !== 'success' || !payload.product) return null;

    const product = payload.product;
    const nutriments = product.nutriments ?? {};
    const name = String(product.product_name || product.generic_name || '').trim();
    if (!name) return null;

    return {
      name,
      brand: product.brands ? String(product.brands).split(',')[0].trim() : null,
      servingSize: product.serving_size ? String(product.serving_size).trim() : null,
      calories: pickServing(nutriments, 'energy-kcal'),
      protein: pickServing(nutriments, 'proteins'),
      carbs: pickServing(nutriments, 'carbohydrates'),
      fat: pickServing(nutriments, 'fat'),
      fiber: pickServing(nutriments, 'fiber'),
    };
  } catch (error) {
    console.warn('[BarcodeLookup] Lookup failed:', error);
    return null;
  }
}
